import { createHash } from 'node:crypto';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleSolanaRequest, resetSolanaState } from './solanaHandler';
import { solanaRejectionResponse } from './solanaVaultResponse';
import { toProviderError } from '../../injected/provider-error';
import { failedEventPatch, initialApprovalView } from '@extension/shared';

const mocks = vi.hoisted(() => ({
  addEvent: vi.fn(),
  updateEventById: vi.fn(),
  getPubkeys: vi.fn(),
  signatureComplete: vi.fn(),
}));
vi.mock('@extension/storage', () => ({ requestStorage: mocks, assetContextStorage: { get: () => null } }));
vi.mock('../wallet', () => ({
  getPubkeys: mocks.getPubkeys,
  getSdk: () => ({ getClient: () => ({ getApiKey: () => 'test' }) }),
}));
vi.mock('../signatureComplete', () => ({ signatureComplete: mocks.signatureComplete }));
vi.mock('../pioneerKey', () => ({ ensureQueryKey: async () => 'test' }));

// Offline v0 fixture with only AdvanceNonceAccount, a synthetic nonce account
// and a fixed Ed25519 signature. No RPC, hardware or real accounts involved.
const owner = '72Pbk7SKfZsvBR2CPUU3fgt29YH1oDf3px84fBgSB9Ks';
const message = Buffer.concat([
  Buffer.of(0x80, 1, 0, 2, 4),
  base58.decode(owner),
  Buffer.alloc(32, 8),
  base58.decode('SysvarRecentB1ockHashes11111111111111111111'),
  Buffer.alloc(32),
  Buffer.alloc(32, 7),
  Buffer.of(1, 3, 3, 1, 2, 0, 4, 4, 0, 0, 0, 0),
]);
const signature = Buffer.from(
  'rLTmUY7A5lXVSayGScopVmJv3egaTcVaS9JALdqQoD0sME54UDo2uMgWJ2MP9ZkbYTG9vHTkBYKrFyXe7pgIAg==',
  'base64',
);
const unsigned = Buffer.concat([Buffer.of(1), Buffer.alloc(64), message]);
const signed = Buffer.concat([Buffer.of(1), signature, message]);
const report = {
  version: 1,
  chain: 'Solana',
  protectionLevel: 'P2',
  headline: 'Advance nonce',
  transactionFingerprint: createHash('sha256').update(message).digest('hex'),
  simulation: {},
  findings: [],
  limitations: [],
  claims: [],
};
const approve = vi.fn();
const sign = vi.fn();
const broadcast = vi.fn();
const preview = vi.fn();
const decode = vi.fn();
const signOnly = 'solana_signTransaction';
const send = 'solana_signAndSendTransaction';
const handle = (method: string, accountAddress = owner) =>
  handleSolanaRequest(method, [[...unsigned], { accountAddress }], { id: 'qa' }, '', null, approve);

beforeEach(() => {
  vi.resetAllMocks();
  resetSolanaState();
  mocks.addEvent.mockResolvedValue(true);
  mocks.getPubkeys.mockReturnValue([{ address: owner, accountIndex: 2, note: 'Solana account 2' }]);
  approve.mockResolvedValue({ success: true });
  preview.mockReturnValue(report);
  decode.mockReturnValue({ solanaDecoded: { version: 'v0' } });
  sign.mockReturnValue({ serializedTx: signed.toString('base64'), clearSignReport: report });
  broadcast.mockReturnValue({ txid: base58.encode(signature) });
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({}) } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      switch (new URL(url).pathname) {
        case '/solana/decode-transaction':
          return Response.json(decode(body));
        case '/clearsign/report':
          return Response.json(preview(body));
        case '/solana/sign-transaction': {
          const response = await sign(body);
          return response instanceof Response ? response : Response.json(response);
        }
        case '/api/v1/broadcast':
          return Response.json(broadcast(body));
        default:
          throw new Error('Unexpected request: ' + url);
      }
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('Solana dApp signing', () => {
  it('preserves the original nonce through both previews, approval and sign-only', async () => {
    expect(await handle(signOnly)).toEqual([...signed]);
    const raw_tx = unsigned.toString('base64');
    expect(decode).toHaveBeenCalledWith({ raw_tx });
    expect(preview).toHaveBeenCalledWith({ raw_tx, chain: 'solana', owner });
    expect(approve).toHaveBeenCalledOnce();
    expect(approve.mock.invocationCallOrder[0]).toBeLessThan(sign.mock.invocationCallOrder[0]);
    const card = mocks.addEvent.mock.calls[0][0];
    expect(card.unsignedTx.txBase64).toBe(raw_tx);
    expect(card.solanaTx.warnings).toContainEqual(expect.objectContaining({ code: 'ADVANCE_NONCE' }));
    expect(sign).toHaveBeenCalledWith({ raw_tx, address_n: [0x8000002c, 0x800001f5, 0x80000002, 0x80000000] });
    expect(mocks.updateEventById).toHaveBeenCalledWith('qa', {
      clearSignVerification: 'verified',
      clearSignReport: report,
    });
    expect(mocks.signatureComplete).toHaveBeenCalledWith('qa');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each([signOnly, send])(
    'reports Desktop rejection cleanly for %s without returning or submitting bytes',
    async method => {
      sign.mockReturnValue(Response.json({ error: 'Signing rejected by user' }, { status: 403 }));
      const error = await handle(method).catch(failure => failure);
      expect(error).toMatchObject({
        code: 4001,
        kind: 'user_rejected',
        message: 'Signing request declined.',
      });
      const reply = solanaRejectionResponse(error, false);
      expect(toProviderError(reply?.error)).toMatchObject({ code: 4001, message: error.message });
      expect(solanaRejectionResponse(error, true)).toEqual({ error: error.message });
      const event = { id: 'qa', status: 'approved' };
      const patch = failedEventPatch(event, error.message, error.kind);
      expect(initialApprovalView({ ...event, ...patch })).toMatchObject({
        mode: 'failed',
        errorKind: 'user_rejected',
        error: error.message,
      });
      expect(sign).toHaveBeenCalledOnce();
      expect(mocks.signatureComplete).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    },
  );

  it.each([
    [401, { error: 'Signing rejected by user' }, 4100],
    [403, { error: 'Host not allowed' }, 4100],
    [403, { error: 'One-shot blind-signing consent required' }, 4100],
    [403, { error: 'Signing rejected by user', code: 'POLICY_DENIED' }, 4100],
    [403, { error: 'Signing rejected by user', code: 'APPROVAL_TIMEOUT' }, -32603],
    [500, { error: 'Action cancelled', code: 4 }, -32603],
    [501, { error: 'Unsupported firmware' }, 4200],
  ] as const)('keeps non-rejections distinct and redacts Desktop payloads %#', async (status, error, code) => {
    sign.mockReturnValue(Response.json({ ...error, raw_tx: 'private' }, { status }));
    const result = await handle(send).catch(failure => failure);
    expect(result).toMatchObject({ code });
    expect(result.kind).not.toBe('user_rejected');
    expect(solanaRejectionResponse(result, false)).toBeUndefined();
    expect(result.message).not.toMatch(/private|raw_tx|Signing rejected by user/);
    expect(sign).toHaveBeenCalledOnce();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each([
    ['TimeoutError', 'timeout'],
    ['TypeError', undefined],
  ])('keeps a lost signing reply distinct from rejection (%s)', async (name, kind) => {
    sign.mockRejectedValue(Object.assign(new Error('private'), { name }));
    const failure = await handle(send).catch(error => error);
    expect(failure).toMatchObject({ code: -32603 });
    expect(failure.kind).toBe(kind);
    expect(failure.message).not.toContain('private');
    expect(sign).toHaveBeenCalledOnce();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('broadcasts the verified bytes and returns only the transaction ID on sign-and-send', async () => {
    expect(await handle(send)).toBe(base58.encode(signature));
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ serialized: signed.toString('base64') }));
  });

  it('propagates a definitive broadcast error without signing again', async () => {
    broadcast.mockReturnValue({ error: 'Block height exceeded' });
    await expect(handle(send)).rejects.toThrow(/Block height exceeded/);
    expect(sign).toHaveBeenCalledOnce();
    expect(broadcast).toHaveBeenCalledOnce();
  });

  it.each([signOnly, send])('refuses a changed nonce even with a matching report for %s', async method => {
    const altered = Buffer.from(signed);
    altered[1 + 64 + 5 + 4 * 32] ^= 1;
    sign.mockReturnValue({ serializedTx: altered.toString('base64'), clearSignReport: report });
    await expect(handle(method)).rejects.toThrow(/differs/);
    expect(mocks.updateEventById).not.toHaveBeenCalled();
    expect(mocks.signatureComplete).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each([signOnly, send])('ignores dApp twoStep and refresh options and pins the blockhash for %s', async method => {
    // The returned memo has a valid signature for the replacement blockhash.
    // A site cannot opt in to changing the message approved in the extension.
    const payer = Buffer.from('CKN0ce2FUtyNLzlR6q6U8nM38FyOrHDvN4YWzetaWes=', 'base64');
    const accountAddress = base58.encode(payer);
    const memo = base58.decode('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
    const tx = (hash: number) =>
      Buffer.concat([Buffer.of(1, 0, 1, 2), payer, memo, Buffer.alloc(32, hash), Buffer.of(1, 1, 0, 2, 0x71, 0x61)]);
    const requested = Buffer.concat([Buffer.of(1), Buffer.alloc(64), tx(1)]);
    const replacementSig = Buffer.from(
      'PIGDulle/tD6h4SjBRu5rkGuE+1FFWg+T0+o2l3YnTe6KYVcoKx4L+BlsPs6C+XsvzHy4fFVbPKh4KcKsaRADQ==',
      'base64',
    );
    const replaced = Buffer.concat([Buffer.of(1), replacementSig, tx(0)]);
    const originalReport = {
      ...report,
      headline: 'Memo',
      transactionFingerprint: createHash('sha256').update(tx(1)).digest('hex'),
    };
    mocks.getPubkeys.mockReturnValue([{ address: accountAddress, accountIndex: 2, note: 'Solana account 2' }]);
    preview.mockReturnValue(originalReport);
    sign.mockReturnValue({ serializedTx: replaced.toString('base64'), clearSignReport: originalReport });
    const options = { accountAddress, twoStep: true, refresh: true, refreshBlockhash: true };
    await expect(
      handleSolanaRequest(method, [[...requested], options], { id: 'qa' }, '', null, approve),
    ).rejects.toThrow(/differs from the approved transaction/);
    expect(sign).toHaveBeenCalledOnce();
    expect(sign).toHaveBeenCalledWith({
      raw_tx: requested.toString('base64'),
      address_n: [0x8000002c, 0x800001f5, 0x80000002, 0x80000000],
    });
    expect(mocks.updateEventById).not.toHaveBeenCalled();
    expect(mocks.signatureComplete).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each(['P0', 'firmwareCannotSign'])('enforces %s even if the panel accepts', async reason => {
    if (reason === 'P0') preview.mockReturnValue({ ...report, protectionLevel: 'P0' });
    else decode.mockReturnValue({ firmwareCannotSign: true });
    await expect(handle(send)).rejects.toThrow(/blocked|cannot sign/);
    expect(sign).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each([{ protectionLevel: 'P0' }, { transactionFingerprint: 'changed' }])(
    'withholds a valid signature on an unsafe final report %j',
    async patch => {
      sign.mockReturnValue({ serializedTx: signed.toString('base64'), clearSignReport: { ...report, ...patch } });
      await expect(handle(send)).rejects.toThrow(/blocked|fingerprint changed/);
      expect(mocks.updateEventById).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    },
  );

  it('rejects a known account absent from the signer list before approval', async () => {
    const other = base58.encode(Buffer.alloc(32, 5));
    mocks.getPubkeys.mockReturnValue([{ address: other, accountIndex: 0, note: 'Solana account 0' }]);
    await expect(handle(signOnly, other)).rejects.toThrow(/not a signer/);
    expect(approve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('allows a valid signature without a final report but marks it unverified', async () => {
    sign.mockReturnValue({ serializedTx: signed.toString('base64') });
    expect(await handle(signOnly)).toEqual([...signed]);
    expect(mocks.updateEventById).toHaveBeenCalledWith('qa', { clearSignVerification: 'unverified' });
  });

  it('accepts the original wire fingerprint for Vault 1.7.7 when simulation was unavailable', async () => {
    const unavailable = {
      ...report,
      transactionFingerprint: createHash('sha256').update(unsigned).digest('hex'),
      simulation: { status: 'unavailable' },
    };
    preview.mockReturnValue(unavailable);
    sign.mockReturnValue({ serializedTx: signed.toString('base64'), clearSignReport: unavailable });
    expect(await handle(signOnly)).toEqual([...signed]);
  });

  it('refuses two matching reports over the wrong bytes before approval', async () => {
    const wrong = { ...report, transactionFingerprint: createHash('sha256').update(signed).digest('hex') };
    preview.mockReturnValue(wrong);
    sign.mockReturnValue({ serializedTx: signed.toString('base64'), clearSignReport: wrong });
    await expect(handle(send)).rejects.toThrow(/does not match/);
    expect(approve).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });

  it('checks the final report independently if the preview was unavailable', async () => {
    preview.mockReturnValue({});
    sign.mockReturnValue({
      serializedTx: signed.toString('base64'),
      clearSignReport: { ...report, chain: 'Ethereum' },
    });
    await expect(handle(send)).rejects.toThrow(/does not match/);
    expect(broadcast).not.toHaveBeenCalled();
    expect(mocks.updateEventById).not.toHaveBeenCalled();
  });
});
