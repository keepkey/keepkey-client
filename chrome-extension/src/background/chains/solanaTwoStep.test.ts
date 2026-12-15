import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleSolanaRequest, resetSolanaState } from './solanaHandler';
import type { ClearSignReport } from '../clearSignReport';
import { assertTwoStepTransfer, verifyTwoStepTransfer } from './solanaTwoStep';

// Synthetic one-use key and dummy blockhashes. Mutated messages are signed
// independently so a valid signature alone cannot make these tests pass.
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const sender = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
const owner = base58.encode(sender);
const destination = Buffer.alloc(32, 8);
const recipient = base58.encode(destination);
const lamports = 1_000_000_009n;
const amount = Buffer.alloc(8);
amount.writeBigUInt64LE(lamports);
const message = (hash: number) =>
  Buffer.concat([
    Buffer.of(1, 0, 1, 3),
    sender,
    destination,
    Buffer.alloc(32),
    Buffer.alloc(32, hash),
    Buffer.of(1, 2, 2, 0, 1, 12, 2, 0, 0, 0),
    amount,
  ]);
const wire = (msg: Buffer, signed = false) =>
  Buffer.concat([Buffer.of(1), signed ? sign(null, msg, privateKey) : Buffer.alloc(64), msg]);
const fingerprint = (tx: Buffer) => createHash('sha256').update(tx.subarray(65)).digest('hex');

function report(tx: Buffer, slot: number) {
  const transactionFingerprint = fingerprint(tx);
  const simulation = {
    version: 1,
    chain: 'Solana',
    transactionFingerprint,
    status: 'success' as const,
    stateReference: { blockOrSlot: String(slot), endpoint: 'https://synthetic.invalid' },
    assetChanges: [
      {
        asset: { kind: 'native' as const, id: 'solana:native', symbol: 'SOL', decimals: 9 },
        account: owner,
        delta: String(-lamports - 5000n),
        confidence: 'observed' as const,
      },
    ],
    authorityChanges: [],
    invokedCode: [{ address: '11111111111111111111111111111111', invocation: 'program' }],
    warnings: [],
    unknowns: [],
    fee: { asset: 'SOL', amount: '5000' },
    completeness: {
      accountCoverage: 'complete',
      tokenCoverage: 'complete',
      authorityCoverage: 'complete',
      innerExecution: 'complete',
    },
  };
  return {
    version: 1,
    chain: 'Solana',
    generatedAt: slot * 1000,
    transactionFingerprint,
    protectionLevel: 'P3',
    headline: 'Simulated',
    descriptor: { source: 'none', authenticated: false },
    simulation,
    findings: [{ code: 'ASSETS_LEAVE_WALLET', severity: 'warning', message: 'SOL leaves wallet' }],
    limitations: [],
    claims: [{ source: 'simulation', statement: 'Prediction at slot ' + slot }],
  } satisfies ClearSignReport;
}

function fixture(finalMessage = message(9)) {
  const original = wire(message(7));
  const signed = wire(finalMessage, true);
  const initial = report(original, 100);
  const result = {
    serializedTx: signed.toString('base64'),
    originalFingerprint: fingerprint(original),
    clearSignReport: report(signed, 102),
    lifetime: {
      blockhash: base58.encode(finalMessage.subarray(100, 132)),
      minContextSlot: 101,
      lastValidBlockHeight: 253,
    },
  };
  const verify = () => verifyTwoStepTransfer(original, signed, owner, recipient, lamports, initial, result);
  return { original, signed, initial, result, verify };
}

describe('extension-built two-step SOL transfer', () => {
  it('binds both reports, verifies the final signature and does not mutate the approved Buffer', async () => {
    const { original, signed, initial, result, verify } = fixture();
    assertTwoStepTransfer(original, owner, recipient, lamports, initial);
    await expect(verify()).resolves.toEqual({
      signature: base58.encode(signed.subarray(1, 65)),
      lifetime: result.lifetime,
    });
    expect(original).toEqual(wire(message(7)));
  });

  it('checks exact payment terms before requesting a signature', () => {
    const { original, initial } = fixture();
    expect(() => assertTwoStepTransfer(original, recipient, owner, lamports, initial)).toThrow();
    expect(() => assertTwoStepTransfer(original, owner, owner, lamports, initial)).toThrow();
    expect(() => assertTwoStepTransfer(original, owner, recipient, lamports + 1n, initial)).toThrow();
    const zero = Buffer.from(original);
    zero.fill(0, zero.length - 8);
    expect(() => assertTwoStepTransfer(zero, owner, recipient, 0n, report(zero, 100))).toThrow();
  });

  it('refuses noncanonical or presigned inputs even with an updated report', () => {
    const { original } = fixture();
    // Placeholder, header, program, account order, discriminator, trailing data.
    const invalid = [1, 64, 67, 133, 198, 200, 201, 203].map(offset => {
      const tx = Buffer.from(original);
      tx[offset] ^= 1;
      return tx;
    });
    invalid.push(
      wire(message(0)),
      wire(Buffer.concat([Buffer.of(0x80), message(7), Buffer.of(0)])),
      Buffer.concat([original, Buffer.of(0)]),
    );
    for (const tx of invalid) {
      expect(() => assertTwoStepTransfer(tx, owner, recipient, lamports, report(tx, 100))).toThrow();
    }
  });

  it.each([2, 4, 36, 68, 132, 135, 138, 142])(
    'rejects a valid replacement signature after message edit at %i',
    async offset => {
      const updated = message(9);
      updated[offset] ^= 1;
      await expect(fixture(updated).verify()).rejects.toThrow(/differs/);
    },
  );

  it.each([0, 7])('rejects a zero or reused final blockhash %i', async hash => {
    await expect(fixture(message(hash)).verify()).rejects.toThrow(/blockhash/);
  });

  it('rejects a forged signature even with correctly bound reports and serialized bytes', async () => {
    const { signed, result, verify } = fixture();
    signed[1] ^= 1;
    result.serializedTx = signed.toString('base64');
    await expect(verify()).rejects.toThrow(/signature/);
  });

  it.each([
    { lastValidBlockHeight: 0 },
    { lastValidBlockHeight: Number.MAX_SAFE_INTEGER + 1 },
    { lastValidBlockHeight: '253' },
    { minContextSlot: 100.5 },
    { minContextSlot: 99 },
    { minContextSlot: 103 },
    { minContextSlot: null },
    { blockhash: base58.encode(Buffer.alloc(32, 3)) },
  ])('rejects malformed or contradictory lifetime %j', async patch => {
    const { result, verify } = fixture();
    Object.assign(result.lifetime, patch);
    await expect(verify()).rejects.toThrow();
  });

  it('binds the returned serialized bytes and original fingerprint independently', async () => {
    const { original, result, verify } = fixture();
    result.originalFingerprint = result.originalFingerprint.toUpperCase();
    await expect(verify()).rejects.toThrow();
    result.originalFingerprint = fingerprint(original);
    result.serializedTx = original.toString('base64');
    await expect(verify()).rejects.toThrow();
  });

  it('requires matching transfer fees even when the second simulation agrees with the new fee', async () => {
    const { result, verify } = fixture();
    const sim = result.clearSignReport.simulation;
    sim.fee.amount = '5001';
    sim.assetChanges[0].delta = String(-lamports - 5001n);
    await expect(verify()).rejects.toThrow(/fee/);
  });

  it('refuses newly introduced warnings and coverage changes', async () => {
    const { result, verify } = fixture();
    result.clearSignReport.findings[0].message = 'Different warning';
    await expect(verify()).rejects.toThrow(/risks/);
    const second = fixture();
    second.result.clearSignReport.simulation.completeness.innerExecution = 'unknown';
    await expect(second.verify()).rejects.toThrow();
  });

  it.each(['initial', 'final'])('checks the %s simulation, findings and both fingerprint fields', async stage => {
    const danger = { code: 'RISK', severity: 'danger', message: 'Unknown risk' };
    const patches: Array<(r: ReturnType<typeof report>) => void> = [
      r => {
        r.transactionFingerprint = '0'.repeat(64);
      },
      r => {
        r.simulation.transactionFingerprint = '1'.repeat(64);
      },
      r => {
        r.simulation.chain = 'Ethereum';
      },
      r => Object.assign(r, { protectionLevel: 'P0' }),
      r => Object.assign(r, { descriptor: { source: 'runtime', authenticated: false } }),
      r => Object.assign(r.simulation, { completeness: {} }),
      r => Object.assign(r, { findings: [danger] }),
      r => Object.assign(r, { limitations: [danger] }),
      r => Object.assign(r, { rating: { riskLevel: 'critical' } }),
      r => Object.assign(r.simulation, { status: 'unavailable' }),
      r => Object.assign(r.simulation, { status: 'revert' }),
      r => Object.assign(r.simulation, { status: 'incomplete' }),
      r => Object.assign(r.simulation, { warnings: [danger] }),
      r => Object.assign(r.simulation, { unknowns: [danger] }),
      r => Object.assign(r.simulation, { authorityChanges: [{ kind: 'owner' }] }),
      r => Object.assign(r.simulation, { fee: undefined }),
      r => {
        r.simulation.fee.asset = 'ETH';
      },
      r => {
        r.simulation.fee.amount = '0';
      },
      r => {
        r.simulation.assetChanges[0].delta = String(-lamports);
      },
      r => {
        r.simulation.assetChanges[0].account = recipient;
      },
      r => {
        r.simulation.invokedCode[0].address = recipient;
      },
      r => {
        r.simulation.assetChanges.push(r.simulation.assetChanges[0]);
      },
    ];
    for (const patch of patches) {
      const { original, initial, result, verify } = fixture();
      patch(stage === 'initial' ? initial : result.clearSignReport);
      if (stage === 'initial')
        expect(() => assertTwoStepTransfer(original, owner, recipient, lamports, initial)).toThrow();
      await expect(verify()).rejects.toThrow();
    }
  });
});

const mocks = vi.hoisted(() => ({
  addEvent: vi.fn(),
  updateEventById: vi.fn(),
  getEventById: vi.fn(),
  context: vi.fn(),
  pubkeys: vi.fn(),
}));
vi.mock('@extension/storage', () => ({ requestStorage: mocks, assetContextStorage: { get: mocks.context } }));
vi.mock('../wallet', () => ({
  getPubkeys: mocks.pubkeys,
  getSdk: () => ({ getClient: () => ({ getApiKey: () => 'fixture' }) }),
}));
vi.mock('../pioneerKey', () => ({ ensureQueryKey: async () => 'fixture' }));

describe('side panel SOL transfer through both REST calls and one submission', () => {
  const network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
  const caip = network + '/slip44:501';
  const transfer = { caip, accountIndex: 2, amount: { amount: '1.000000009' }, recipient };
  const reviewId = '09f93403-0f80-43c0-ad3f-71ac2ac35a4b';
  const run = (trusted = true, payload = transfer) =>
    handleSolanaRequest(
      'transfer',
      [payload],
      { id: 'evt', fromSidePanel: true, siteUrl: 'KeepKey Browser Extension' },
      '',
      null,
      approve,
      trusted,
    );
  const approve = vi.fn();
  const attempts: string[] = [];
  const submits: string[] = [];
  let fail: string;
  let tx: ReturnType<typeof fixture>;
  let txid: string;
  beforeEach(() => {
    vi.resetAllMocks();
    resetSolanaState();
    attempts.length = submits.length = 0;
    fail = '';
    tx = fixture();
    txid = base58.encode(tx.signed.subarray(1, 65));
    mocks.context.mockReturnValue({ networkId: network, caip });
    mocks.pubkeys.mockReturnValue([{ address: owner, accountIndex: 2, note: 'Solana account 2' }]);
    mocks.addEvent.mockResolvedValue(true);
    approve.mockImplementation(async () => {
      attempts.push('approve');
      if (fail === 'disconnect') resetSolanaState();
      return { success: fail !== 'reject' };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({}) } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        const body = init.body ? JSON.parse(String(init.body)) : {};
        attempts.push(path === '/' ? body.method : path);
        switch (path) {
          case '/solana/two-step':
            if (fail === 'probeDenied') return Response.json({ error: 'Signing rejected by user' }, { status: 403 });
            if (fail === 'locked') return Response.json({ version: 1, available: false, reason: 'locked' });
            if (fail === 'old') return new Response('', { status: 404 });
            return Response.json({ version: 1, available: true, network, capability: 36 });
          case '/solana/two-step/prepare':
            expect(body).toEqual({
              owner,
              recipient,
              lamports: String(lamports),
              address_n: [0x8000002c, 0x800001f5, 0x80000002, 0x80000000],
              raw_tx: tx.original.toString('base64'),
            });
            return Response.json({ version: 1, reviewId, clearSignReport: tx.initial });
          case '/solana/sign-transfer-two-step':
            expect(body).toEqual({ reviewId });
            if (fail === 'rejectDevice') return new Response('', { status: 403 });
            if (fail === 'rejectDesktop') return Response.json({ error: 'Signing rejected by user' }, { status: 403 });
            if (fail === 'rejectCode') return Response.json({ details: { code: 'USER_REJECTED' } }, { status: 403 });
            if (fail === 'tamper') tx = fixture(message(9).fill(8, 36, 37).fill(6, 40, 41));
            return Response.json({ version: 1, ...tx.result });
          case '/clearsign/report':
            return Response.json(tx.initial);
          case '/solana/sign-transaction':
            throw new Error('legacy selected');
          case '/api/v1/broadcast':
            submits.push(body.serialized);
            if (fail === 'lost') throw new Error('lost response');
            return Response.json({ txid: fail === 'wrongTxid' ? 'wrong' : txid });
          case '/':
            switch (body.method) {
              case 'getLatestBlockhash':
                return Response.json({ result: { value: { blockhash: base58.encode(Buffer.alloc(32, 7)) } } });
              case 'getHealth':
                return Response.json({ result: 'ok' });
              case 'getGenesisHash':
                return Response.json({
                  result: fail === 'cluster' ? 'other' : '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
                });
              case 'getBlockHeight':
                return Response.json({ result: fail === 'expired' ? 253 : 201 });
              case 'isBlockhashValid':
                expect(body.params).toEqual([
                  tx.result.lifetime.blockhash,
                  { minContextSlot: 101, commitment: 'confirmed' },
                ]);
                return Response.json({ result: { context: { slot: 102 }, value: fail !== 'invalid' } });
            }
        }
        throw new Error('Unexpected request ' + path);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses the locally-built transfer for the card, verifies the refresh, then sends only the refreshed wire', async () => {
    await expect(run()).resolves.toBe(txid);
    expect(attempts.slice(0, 5)).toEqual([
      '/solana/two-step',
      'getLatestBlockhash',
      '/solana/two-step/prepare',
      'approve',
      '/solana/sign-transfer-two-step',
    ]);
    expect(attempts.at(-1)).toBe('/api/v1/broadcast');
    expect(submits).toEqual([tx.result.serializedTx]);
    const event = mocks.addEvent.mock.calls[0][0];
    expect(event.unsignedTx.solanaTwoStep).toBe(true);
    expect(event.unsignedTx.txBase64).toBe(tx.original.toString('base64'));
    expect(JSON.stringify(event)).not.toContain(reviewId);
    expect(mocks.updateEventById).toHaveBeenCalledWith(
      'evt',
      expect.objectContaining({
        clearSignVerification: 'verified',
        originalFingerprint: tx.initial.transactionFingerprint,
      }),
    );
  });

  it('never falls back to direct signing when locked', async () => {
    fail = 'locked';
    await expect(run()).rejects.toThrow('Unlock KeepKey');
    expect(attempts).toEqual(['/solana/two-step']);
    expect(submits).toEqual([]);
  });

  it.each(['reject', 'disconnect', 'rejectDevice', 'tamper', 'cluster', 'expired', 'invalid'])(
    'fails closed on %s',
    async problem => {
      fail = problem;
      await expect(run()).rejects.toThrow();
      expect(attempts).not.toContain('/solana/sign-transaction');
      expect(attempts.filter(a => a === '/solana/sign-transfer-two-step')).toHaveLength(
        ['reject', 'disconnect'].includes(problem) ? 0 : 1,
      );
      expect(submits).toEqual([]);
    },
  );

  it.each([
    ['rejectDesktop', 4001],
    ['rejectCode', 4001],
    ['rejectDevice', 4100],
    ['probeDenied', 4100],
  ] as const)('only reports an explicit signing rejection as 4001 (%s)', async (problem, code) => {
    fail = problem;
    const failure = await run().catch(error => error);
    expect(failure).toMatchObject({ code });
    expect(failure.kind).toBe(code === 4001 ? 'user_rejected' : undefined);
    expect(attempts.filter(a => a === '/solana/sign-transfer-two-step')).toHaveLength(
      problem === 'probeDenied' ? 0 : 1,
    );
    expect(attempts).not.toContain('/solana/sign-transaction');
    expect(submits).toEqual([]);
  });

  it.each(['lost', 'wrongTxid'])('never repeats an ambiguous submission on %s', async problem => {
    fail = problem;
    await expect(run()).rejects.toMatchObject({
      message: expect.stringMatching(/unconfirmed/),
      kind: 'broadcast_unknown',
      txid,
    });
    expect(submits).toHaveLength(1);
    expect(attempts).not.toContain('sendTransaction');
    expect(attempts.filter(a => a.startsWith('/solana/sign'))).toHaveLength(1);
  });

  it('a forged sender label never opts in, and older Desktop keeps legacy behavior', async () => {
    await expect(run(false)).rejects.toThrow(/Could not receive a reply/);
    expect(attempts.at(-1)).toBe('/solana/sign-transaction');
    expect(attempts).not.toContain('/solana/two-step');
    fail = 'old';
    await expect(run()).rejects.toThrow(/Could not receive a reply/);
    expect(attempts.at(-1)).toBe('/solana/sign-transaction');
    expect(attempts).not.toContain('/solana/two-step/prepare');
  });

  it('rejects fractions smaller than a lamport and overflowing amounts', async () => {
    for (const amount of ['0.0000000009', '18446744073.709551616', '1.2sol']) {
      await expect(run(true, { ...transfer, amount: { amount } })).rejects.toThrow();
    }
    expect(attempts).toEqual([]);
  });
});
