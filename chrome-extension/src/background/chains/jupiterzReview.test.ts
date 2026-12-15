// Offline only. Set JUPITERZ_FIXTURE_DIR to replay the actual REST test responses.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base58, base64 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_DEVNET } from '../testnetPresets';
import { cancelJupiterZOrder, handleSolanaRequest, noteSolanaRequest, resetSolanaState } from './solanaHandler';
import { readJupiterZOrder } from './solana-jupiterz';
import { fixtures } from './fixtures/jupiterz.json';

const mocks = vi.hoisted(() => ({
  addEvent: vi.fn(),
  getNetwork: vi.fn(),
  updateEventById: vi.fn(),
  getPubkeys: vi.fn(),
  signatureComplete: vi.fn(),
}));
vi.mock('@extension/storage', () => ({ requestStorage: mocks, assetContextStorage: { get: mocks.getNetwork } }));
vi.mock('../wallet', () => ({
  getPubkeys: mocks.getPubkeys,
  getSdk: () => ({ getClient: () => ({ getApiKey: () => 'test' }) }),
}));
vi.mock('../signatureComplete', () => ({ signatureComplete: mocks.signatureComplete }));
vi.mock('../pioneerKey', () => ({ ensureQueryKey: async () => 'test' }));

const dir = process.env.JUPITERZ_FIXTURE_DIR;
function reply(i: number, path: string): any {
  if (dir) return JSON.parse(readFileSync(join(dir, i + '-' + path + '.json'), 'utf8'));
  const f = fixtures[i];
  const order = readJupiterZOrder(base64.decode(f.request.raw_tx))!;
  const report = {
    version: 1,
    chain: 'Solana',
    protectionLevel: 'P1',
    headline: 'Unverified',
    transactionFingerprint: f.messageSha256,
    descriptor: { source: 'none', authenticated: false, expiresAt: order.expiresAt },
    simulation: { status: 'incomplete' },
    findings: [],
    limitations: [],
    claims: [],
  };
  if (path === 'report') return report;
  if (path === 'decode-transaction')
    return {
      solanaDecoded: { version: 'v0', staticAccountCount: 12, feePayer: f.maker, instructions: [], jupiterZ: order },
      requiresBlindSigningConsent: true,
    };
  return { ...f.expected, clearSignReport: report };
}

const deadline = Date.UTC(2030, 0, 1);
beforeEach(() => {
  vi.resetAllMocks();
  resetSolanaState();
  mocks.addEvent.mockResolvedValue(true);
  mocks.updateEventById.mockResolvedValue(true);
  vi.spyOn(Date, 'now').mockReturnValue(deadline - 60_000);
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({}) } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function run(i: number, submit: boolean, mode = 'ok') {
  const f = fixtures[i];
  const txid = base58.encode(base64.decode(f.expected.serializedTx).subarray(1, 65));
  const input = Array.from(base64.decode(f.request.raw_tx));
  if (mode === 'bad-maker') input[1] ^= 1;
  if (mode === 'taker-filled') input[65] = 1;
  const calls: string[] = [];
  const signRequests: unknown[] = [];
  const sent: string[] = [];
  const cancellations: boolean[] = [];
  const approve = vi.fn().mockImplementation(async (...args: any[]) => {
    args[6]?.onShown?.();
    if (mode === 'other-disconnect' || mode === 'site-disconnect')
      await handleSolanaRequest(
        'solana_disconnect',
        [],
        { origin: mode === 'other-disconnect' ? 'https://other.test' : 'https://app.uniswap.org' },
        '',
        null,
        vi.fn(),
      );
    if (mode === 'network-switch') mocks.getNetwork.mockReturnValue(SOLANA_DEVNET);
    if (mode === 'late-approval') vi.mocked(Date.now).mockReturnValue(deadline);
    if (mode === 'disconnect') resetSolanaState();
    if (mode === 'mutated-request') input[540] ^= 1;
    return { success: mode !== 'deny' };
  });
  const index = mode === 'third-account' ? 2 : 0;
  mocks.getPubkeys.mockReturnValue([
    { address: f.taker, accountIndex: index, note: 'Solana account ' + index },
    ...(mode === 'duplicate-cache' ? [{ address: f.maker, accountIndex: index, note: 'old' }] : []),
  ]);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const path = new URL(url).pathname;
      calls.push(body.method || path);
      switch (path) {
        case '/solana/decode-transaction': {
          const decoded = reply(i, 'decode-transaction');
          if (mode === 'different-pay') decoded.solanaDecoded.jupiterZ.pay = '1 SOL';
          if (mode === 'different-maker') decoded.solanaDecoded.jupiterZ.maker = f.taker;
          if (mode === 'old-vault') delete decoded.solanaDecoded.jupiterZ;
          return Response.json(decoded);
        }
        case '/clearsign/report': {
          const report = reply(i, 'report');
          if (mode === 'late-preview') vi.mocked(Date.now).mockReturnValue(deadline);
          if (mode === 'revert') report.simulation.status = 'revert';
          if (mode === 'new-deadline') report.descriptor.expiresAt++;
          if (mode === 'changed-report') report.transactionFingerprint = 'bad';
          if (mode === 'blocked') report.protectionLevel = 'P0';
          return Response.json(report);
        }
        case '/solana/sign-transaction': {
          signRequests.push(body);
          const result = reply(i, 'sign-transaction');
          if (mode === 'cancel-panel') {
            const active = mocks.addEvent.mock.calls[0][0].id;
            cancellations.push(
              cancelJupiterZOrder('offline'),
              cancelJupiterZOrder(active),
              !!init.signal?.aborted,
              cancelJupiterZOrder(active),
            );
            // Simulate an approval that completes concurrently with cancellation.
          }
          if (mode === 'final-deadline') result.clearSignReport.descriptor.expiresAt++;
          if (mode === 'final-chain') result.clearSignReport.chain = 'Ethereum';
          if (mode === 'final-status') result.clearSignReport.simulation.status = 'revert';
          if (mode === 'false-certification') result.clearSignReport.descriptor.authenticated = true;
          if (mode === 'final-hash') result.clearSignReport.transactionFingerprint = 'bad';
          if (mode === 'bad-sig' || mode === 'new-hash' || mode === 'lost-maker') {
            const wire = base64.decode(result.serializedTx);
            wire[mode === 'new-hash' ? 530 : mode === 'lost-maker' ? 1 : 65] ^= 1;
            result.serializedTx = base64.encode(wire);
          }
          if (mode === 'late-device') vi.mocked(Date.now).mockReturnValue(deadline);
          if (mode === 'missing-sig') delete result.signature;
          if (mode === 'other-sig') result.signature = base64.encode(new Uint8Array(64));
          if (mode === 'no-final-report') delete result.clearSignReport;
          if (mode === 'device-reject') return Response.json({ code: 'SOLANA_DEVICE_REJECTED' }, { status: 403 });
          if (mode === 'host-timeout') return Response.json({ code: 'HOST_APPROVAL_TIMEOUT' }, { status: 408 });
          if (mode === 'switched') resetSolanaState();
          if (mode === 'changed-while-signing') mocks.getNetwork.mockReturnValue(SOLANA_DEVNET);
          return Response.json(result);
        }
        case '/api/v1/broadcast':
          sent.push(body.serialized);
          if (mode === 'timeout') throw Error('synthetic timeout');
          if (mode === 'ambiguous-ids') return Response.json({ txid, results: { txid: 'unrelated' } });
          return Response.json({ txid: mode === 'mismatched-txid' ? 'unrelated' : txid });
      }
      throw Error('Unexpected request in offline test');
    }),
  );
  if (mode === 'expired') vi.mocked(Date.now).mockReturnValue(deadline);
  const requestInfo = {
    id: 'offline',
    origin: 'https://app.uniswap.org',
    siteUrl: 'https://app.uniswap.org/',
    chain: 'solana',
    method: submit ? 'solana_signAndSendTransaction' : 'solana_signTransaction',
  };
  noteSolanaRequest(requestInfo);
  const output = await handleSolanaRequest(
    submit ? 'solana_signAndSendTransaction' : 'solana_signTransaction',
    [
      input,
      {
        accountAddress: mode === 'duplicate-cache' ? f.maker : f.taker,
        chain: mode === 'devnet' ? 'solana:devnet' : 'solana:mainnet',
      },
    ],
    requestInfo,
    '',
    null,
    approve,
  ).catch(e => e);
  const event = mocks.addEvent.mock.calls[0]?.[0];
  if (mode === 'ok' && dir && event)
    writeFileSync(join(dir, i + (submit ? '-send-event.json' : '-sign-event.json')), JSON.stringify(event));
  expect(
    calls.every(route =>
      ['/solana/decode-transaction', '/clearsign/report', '/solana/sign-transaction', '/api/v1/broadcast'].includes(
        route,
      ),
    ),
  ).toBe(true);
  expect(signRequests.length).toBeLessThanOrEqual(1);
  if (signRequests.length)
    expect(signRequests[0]).toEqual({
      ...f.request,
      address_n: f.request.address_n.map((n, i) => (i === 2 ? n + index : n)),
    });
  expect(sent.every(wire => wire === f.expected.serializedTx)).toBe(true);
  if (mode === 'cancel-panel') expect(cancellations).toEqual([false, true, true, false]);
  if (event) expect(cancelJupiterZOrder(event.id)).toBe(false);
  return { output, txid, sent, calls, signRequests, approve, event };
}
describe('JupiterZ on the Solana website routes', () => {
  for (const [i, f] of fixtures.entries())
    for (const submit of [false, true])
      it(
        f.direction +
          ' maker ' +
          (f.makerSigned ? 'present' : 'empty') +
          ' ' +
          (submit ? 'sign and send' : 'sign only'),
        async () => {
          const { output, sent, txid, signRequests, approve, event } = await run(i, submit);
          if (submit && !f.makerSigned) {
            expect(output.message).toMatch(/Missing maker signature/);
            expect(approve).not.toHaveBeenCalled();
            expect(signRequests).toHaveLength(0);
            expect(sent).toHaveLength(0);
            return;
          }
          expect(approve).toHaveBeenCalledOnce();
          expect(approve.mock.calls[0][5]).toBe(deadline);
          expect(signRequests).toHaveLength(1);
          expect(event.id).toMatch(/^[0-9a-f-]{36}$/);
          expect(event.requestInfo.id).toBe(event.id);
          expect(event.jupiterZ).toMatchObject({
            maker: f.maker,
            taker: f.taker,
            messageSha256: f.messageSha256,
            makerSigned: f.makerSigned,
            expiresAt: deadline,
          });
          if (!submit) {
            expect(base64.encode(Uint8Array.from(output))).toBe(f.expected.serializedTx);
            expect(sent).toHaveLength(0);
          } else {
            expect(output).toBe(txid);
            expect(sent).toHaveLength(1);
          }
        },
      );
  it.each(['timeout', 'mismatched-txid', 'ambiguous-ids'])('stops on an ambiguous submission (%s)', async mode => {
    const { output, sent, txid } = await run(1, true, mode);
    expect(output).toMatchObject({ kind: 'broadcast_unknown', txid });
    expect(sent).toHaveLength(1);
  });
  it.each([
    'expired',
    'bad-maker',
    'duplicate-cache',
    'taker-filled',
    'devnet',
    'late-preview',
    'new-deadline',
    'changed-report',
    'blocked',
    'revert',
    'different-pay',
    'different-maker',
    'old-vault',
  ])('refuses before approval (%s)', async mode => {
    const { output, approve, signRequests, sent } = await run(1, true, mode);
    expect(output).toBeInstanceOf(Error);
    expect(approve).not.toHaveBeenCalled();
    expect(signRequests).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it.each(['deny', 'disconnect', 'late-approval', 'network-switch', 'site-disconnect'])(
    'refuses before Desktop signing (%s)',
    async mode => {
      const { output, approve, signRequests, sent } = await run(1, true, mode);
      expect(output).toBeInstanceOf(Error);
      expect(approve).toHaveBeenCalledOnce();
      expect(signRequests).toHaveLength(0);
      expect(sent).toHaveLength(0);
    },
  );
  for (const submit of [false, true])
    it.each([
      'cancel-panel',
      'changed-while-signing',
      'final-deadline',
      'final-hash',
      'final-chain',
      'final-status',
      'false-certification',
      'bad-sig',
      'missing-sig',
      'other-sig',
      'no-final-report',
      'new-hash',
      'lost-maker',
      'switched',
      'late-device',
      'device-reject',
      'host-timeout',
    ])('never releases an invalid result (%s), submit ' + submit, async mode => {
      const { output, signRequests, sent } = await run(1, submit, mode);
      expect(output).toBeInstanceOf(Error);
      if (mode === 'device-reject') expect(output).toMatchObject({ code: 4001, kind: 'user_rejected' });
      if (mode === 'host-timeout') expect(output).toMatchObject({ kind: 'timeout' });
      expect(mocks.signatureComplete).not.toHaveBeenCalled();
      expect(signRequests).toHaveLength(1);
      expect(sent).toHaveLength(0);
    });
  it('uses the selected account derivation path even when the device signs slot 1', async () => {
    const { output, signRequests } = await run(3, false, 'third-account');
    expect(signRequests).toHaveLength(1);
    expect(base64.encode(Uint8Array.from(output))).toBe(fixtures[3].expected.serializedTx);
  });
  it('keeps another origin from cancelling an order', async () => {
    const { output } = await run(0, false, 'other-disconnect');
    expect(base64.encode(Uint8Array.from(output))).toBe(fixtures[0].expected.serializedTx);
  });
  it('logs coarse elapsed times from service worker entry without order contents', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(702);
    const { output } = await run(0, false, 'cold-start');
    clock.mockRestore();
    expect(output).not.toBeInstanceOf(Error);
    const calls = debug.mock.calls.filter(c => c[0] === '[JupiterZ]');
    expect(calls.map(c => c[2])).toEqual(
      expect.arrayContaining(['parsed', 'ready', 'shown', 'approved', 'signature checked', 'returned to site']),
    );
    expect(new Set(calls.map(c => c[1])).size).toBe(1);
    for (const c of calls)
      expect(c).toEqual([
        '[JupiterZ]',
        expect.stringMatching(/^[0-9a-f-]{36}$/),
        expect.stringMatching(/^[a-z ]+$/),
        702,
        'ms',
      ]);
  });
  it('freezes the original wire even when the caller changes its buffer', async () => {
    const { output } = await run(0, false, 'mutated-request');
    expect(base64.encode(Uint8Array.from(output))).toBe(fixtures[0].expected.serializedTx);
  });
});
