import { afterEach, describe, expect, it, vi } from 'vitest';
import { base58 } from '@scure/base';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { handleSwapMessage } from './swapHandler';
import { swapExecutionParams } from '../../../pages/side-panel/src/swap/swapExecution';
import type { UiAsset, SwapQuote } from '../../../pages/side-panel/src/swap/types';
import { SwapReview } from '../../../pages/side-panel/src/swap/SwapReview';
import { SwapScreen } from '../../../pages/side-panel/src/swap/SwapScreen';
import { SwapProgress } from '../../../pages/side-panel/src/swap/SwapProgress';
import { executeSwap, fetchSwapHistory, SwapExecutionError } from '../../../pages/side-panel/src/swap/swapApi';
import { T } from '../../../pages/side-panel/src/swap/theme';
import RequestMethodCard from '../../../pages/side-panel/src/approval/other/RequestMethodCard';
import { renderRequestDetails } from '../../../pages/side-panel/src/approval/other/RequestDetailsCard.render';
import AwaitingApproval from '../../../pages/side-panel/src/approval/AwaitingApproval';

vi.mock('./wallet', () => ({ getSdk: () => ({ getClient: () => ({ getApiKey: () => 'synthetic-key' }) }) }));
vi.mock('@extension/storage', () => ({ keepKeyApiKeyStorage: { getApiKey: async () => 'synthetic-key' } }));
vi.mock('./keepAlive', () => ({ withServiceWorkerKeepAlive: (fn: () => Promise<unknown>) => fn() }));

const network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const support = { version: 1, available: true, capability: 36, network };
const from: UiAsset = {
  chainId: 'solana',
  chainFamily: 'solana',
  caip: network + '/slip44:501',
  symbol: 'SOL',
  asset: 'SOL.SOL',
  name: 'Solana',
  color: 'purple',
  decimals: 9,
};
const to: UiAsset = { ...from, chainId: 'ethereum', caip: 'eip155:1/slip44:60', symbol: 'ETH' };
const quote: SwapQuote = {
  quoteId: 'test-only',
  memo: 'test',
  inboundAddress: '7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ',
  slippageBps: 100,
  estimatedTime: 20,
  fees: { affiliate: '0', outbound: '0', totalBps: 10 },
  expectedOutput: '0.003',
  minimumOutput: '0.0029',
};
const params = swapExecutionParams(from, to, '0.1', quote);
const relay = { ...params, integration: 'relay', relayTx: { serializedTx: 'fixture-only' } };
const token = network + '/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const execute = (input: unknown = params) => handleSwapMessage({ action: 'execute', params: input }, []);
const legacy = '/api/v2/swap/execute';
const twoStep = '/api/v2/swap/execute-solana-two-step';
const txid = base58.encode(new Uint8Array(64).fill(4));

function responses(capabilities: Response, result: Response | Error = Response.json({ data: { txid } })) {
  const paths: string[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
    paths.push(new URL(url).pathname);
    if (init.method === 'POST') {
      if (result instanceof Error) throw result;
      return result;
    }
    return capabilities;
  });
  vi.stubGlobal('fetch', fetcher);
  return { paths, fetcher };
}

afterEach(() => vi.unstubAllGlobals());
describe('built-in Solana swap execution', () => {
  it.each([params, relay, { ...relay, fromCaip: token }])(
    'keeps the reviewed quote on supported routes',
    async input => {
      const { paths, fetcher } = responses(Response.json(support));
      expect(await execute(input)).toMatchObject({ ok: true, data: { txid } });
      expect(paths).toEqual(['/solana/two-step', twoStep]);
      expect(fetcher.mock.calls[1][1]).toMatchObject({
        method: 'POST',
        redirect: 'error',
        body: JSON.stringify(input),
      });
    },
  );

  it.each([
    { ...params, isMax: true },
    { ...params, inboundAddress: '' },
    { ...params, quoteId: undefined },
    { ...params, fromCaip: token },
    { ...params, fromCaip: 'solana:devnet/slip44:501' },
    { ...params, fromChainId: 'ethereum' },
    { ...relay, integration: 'other' },
    { ...relay, allowSolanaBlindSigning: true },
    { ...relay, relayTx: {} },
  ])('does not probe unsupported requests %#', async input => {
    const { paths } = responses(Response.json(support));
    await execute(input);
    expect(paths).toEqual([legacy]);
  });

  it.each([404, 200])('an older Desktop or device keeps one-step signing (%s)', async status => {
    const { paths } = responses(Response.json({ version: 1, available: false }, { status }));
    expect((await execute()).ok).toBe(true);
    expect(paths).toEqual(['/solana/two-step', legacy]);
  });

  it.each(['not-ready', 'locked', 'unavailable', 'unknown'])(
    'never downgrades an interrupted session (%s)',
    async reason => {
      const { paths } = responses(Response.json({ ...support, available: false, reason }));
      expect((await execute()).ok).toBe(false);
      expect(paths).toEqual(['/solana/two-step']);
    },
  );

  it.each([401, 423, 500, 200])('does not start execution after an invalid support response (%s)', async status => {
    const { paths } = responses(Response.json({ ...support, network: 'wrong' }, { status }));
    const result = await execute();
    expect(result.ok).toBe(false);
    expect(result.kind).toBeUndefined();
    expect(paths).toEqual(['/solana/two-step']);
  });

  it.each([
    new Error('connection lost'),
    new Response('not JSON'),
    Response.json({ data: { txid: '' } }),
    Response.json({ data: { txid: 'not-a-transaction' } }),
    Response.json({ data: { txid: '1'.repeat(64) } }),
    ...[404, 409, 423, 503].map(status => Response.json({ error: 'Device busy' }, { status })),
  ])('never repeats or downgrades a refused or ambiguous execution %#', async result => {
    const { paths } = responses(Response.json(support), result);
    expect((await execute()).ok).toBe(false);
    expect(paths).toEqual(['/solana/two-step', twoStep]);
  });
});

describe('native swap errors', () => {
  it.each([true, false])('preserves uncertain submission after a lost reply, two-step %s', async available => {
    const { paths } = responses(Response.json({ ...support, available }), new Error('connection lost'));
    expect(await execute()).toMatchObject({ ok: false, kind: 'broadcast_unknown' });
    expect(paths).toEqual(['/solana/two-step', available ? twoStep : legacy]);
  });

  it.each([
    [403, 'Signing rejected by user', 'user_rejected'],
    [403, 'User cancelled signing on device', 'user_rejected'],
    [403, 'Forbidden', undefined],
    [409, 'Swap quote rejected', undefined],
    [
      502,
      'Solana submission could not be confirmed. Check transaction history before starting another swap.',
      'broadcast_unknown',
    ],
  ] as const)('classifies %s %s', async (status, message, expected) => {
    responses(Response.json(support), Response.json({ error: 'Swap API error', details: message }, { status }));
    expect((await execute()).kind).toBe(expected);
  });

  it.each([undefined, { ok: true, data: {} }, { ok: false, status: 0, kind: 'broadcast_unknown' }])(
    'reports a missing transaction ID or lost worker response once %#',
    async response => {
      const sendMessage = vi.fn((_msg, respond) => respond(response));
      vi.stubGlobal('chrome', { runtime: { sendMessage } });
      await expect(executeSwap(params)).rejects.toMatchObject({ kind: 'broadcast_unknown' });
      expect(sendMessage).toHaveBeenCalledOnce();
    },
  );

  it('distinguishes unavailable history from an empty record set', async () => {
    const sendMessage = vi
      .fn()
      .mockImplementationOnce((_msg, respond) => respond({ ok: false, status: 503 }))
      .mockImplementationOnce((_msg, respond) => respond({ ok: true, data: { entries: [] } }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    await expect(fetchSwapHistory()).rejects.toThrow();
    expect(await fetchSwapHistory()).toEqual([]);
  });

  const issue = 'Server error {"url":"https://unsafe.invalid/secret"}';
  const screen = (execError: SwapExecutionError | null, quoteError: string | null = null) =>
    renderToStaticMarkup(
      createElement(SwapScreen, {
        T,
        from,
        to,
        amount: '0.1',
        quote: null,
        quoteLoading: false,
        quoteError,
        execError,
        onAmount: vi.fn(),
        onPickFrom: vi.fn(),
        onPickTo: vi.fn(),
        onFlip: vi.fn(),
        onDismissError: vi.fn(),
        onHistory: vi.fn(),
        onReview: vi.fn(),
        onBack: vi.fn(),
        onRefreshQuote: vi.fn(),
      }),
    );
  it('directs an uncertain swap to history instead of another attempt', () => {
    const html = screen(new SwapExecutionError(issue, 'broadcast_unknown'));
    expect(html).toContain('Confirmation unknown');
    expect(html).toContain('View swap history');
    expect(html).not.toMatch(/unsafe.invalid|Review Swap|Get a new quote/);
  });
  it.each([
    [true, 408, ''],
    [true, 504, 'gateway timeout'],
    [false, 502, '{"error":'],
    [false, 502, JSON.stringify({ error: 'Swap API error', details: 'RPC timeout' })],
    [false, 503, 'service unavailable'],
    [true, 500, ''],
  ] as const)(
    'keeps ambiguous execution errors on the history path (two-step %s, HTTP %s)',
    async (available, status, body) => {
      const { paths } = responses(Response.json({ ...support, available }), new Response(body, { status }));
      const result = await execute();
      expect(result).toMatchObject({ ok: false, status, kind: 'broadcast_unknown' });
      expect(paths).toEqual(['/solana/two-step', available ? twoStep : legacy]);
      const html = screen(new SwapExecutionError(result.error!, result.kind));
      expect(html).toContain('View swap history');
      expect(html).not.toMatch(/Review Swap|Get a new quote/);
    },
  );
  it('keeps a known unavailable route distinct from a lost submission', async () => {
    responses(
      Response.json(support),
      Response.json({ error: 'Local Solana swap review unavailable' }, { status: 503 }),
    );
    const result = await execute();
    expect(result.ok).toBe(false);
    expect(result.kind).toBeUndefined();
  });
  it('does not treat a quote timeout as a submission', async () => {
    const { paths } = responses(Response.json(support), new Response('', { status: 504 }));
    const result = await handleSwapMessage({ action: 'quote', params: { fromAddress: 'from', toAddress: 'to' } }, []);
    expect(result.ok).toBe(false);
    expect(result.kind).toBeUndefined();
    expect(paths).toEqual(['/api/v2/swap/quote']);
  });
  it('offers fresh quotes without exposing provider text or reusing the previous quote', () => {
    for (const html of [screen(null, issue), screen(new SwapExecutionError(issue, 'user_rejected'))]) {
      expect(html).toContain('Get a new quote');
      expect(html).not.toMatch(/unsafe.invalid|Review Swap/);
    }
  });
  it.each(['pending', 'refunded', 'failed'] as const)('keeps the %s status while hiding raw provider text', status => {
    const html = renderToStaticMarkup(
      createElement(SwapProgress, {
        T,
        from,
        to,
        fromAmount: '0.1',
        expectedOutput: quote.expectedOutput,
        txid,
        statusError: issue,
        status: { status, txid, refundReason: issue },
        onRefresh: vi.fn(),
        onNewSwap: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(html).not.toContain('unsafe.invalid');
    expect(html).toContain(status === 'pending' ? 'Refresh' : status === 'failed' ? 'Swap Failed' : 'Swap Refunded');
    if (status !== 'pending') expect(html).not.toContain('Confirmation unknown');
  });
});

describe('Solana review disclosures', () => {
  const transaction = { type: 'transfer', chain: 'solana', unsignedTx: { solanaTwoStep: true } };
  const render = (event: unknown) => renderToStaticMarkup(createElement(RequestMethodCard, { transaction: event }));
  it('shows review, blockhash refresh and final hold before and during device signing', () => {
    const waiting = renderToStaticMarkup(createElement(AwaitingApproval, { twoStep: true, onCancel: vi.fn() }));
    for (const html of [render(transaction), waiting]) {
      expect(html).toContain('This step does not sign');
      expect(html).toContain('refreshes the Solana blockhash');
      expect(html).toContain('amount, fee and recipient stay the same');
      expect(html).toContain('Hold the button');
    }
    expect(waiting).toContain('Abort Signing');
    const details = renderRequestDetails({
      ...transaction,
      clearSignReport: { simulation: { fee: { asset: 'SOL', amount: '5000' } } },
      solanaTx: {
        feePayer: 'sender',
        solOutLamports: '100000000',
        warnings: [],
        instructions: [
          { title: 'Transfer', known: true, fields: [{ label: 'Recipient', value: quote.inboundAddress }] },
        ],
      },
    });
    expect(details).toContain('0.000005 SOL');
    expect(details).toContain('0.1 SOL');
    expect(details).toContain(quote.inboundAddress);
  });
  it.each([
    { type: 'transfer' },
    { ...transaction, unsignedTx: { solanaTwoStep: 'true' } },
    { ...transaction, type: 'solana_signTransaction' },
    { ...transaction, type: 'solana_signAndSendTransaction' },
  ])('does not advertise two steps for ordinary transfers or dApp requests %#', event => {
    expect(render(event)).not.toContain('two steps');
  });
  it('describes conditional support only on candidate swap reviews', () => {
    const show = (asset: UiAsset) =>
      renderToStaticMarkup(
        createElement(SwapReview, {
          T,
          from: asset,
          to,
          amount: '0.1',
          quote,
          onBack: vi.fn(),
          onConfirm: vi.fn(),
        }),
      );
    expect(show(from)).toContain('On supported routes');
    expect(show(to)).not.toContain('On supported routes');
  });
});
