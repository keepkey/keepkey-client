import { afterEach, describe, expect, it, vi } from 'vitest';
import { base58 } from '@scure/base';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { handleSwapMessage } from './swapHandler';
import { swapExecutionParams } from '../../../pages/side-panel/src/swap/swapExecution';
import type { UiAsset, SwapQuote } from '../../../pages/side-panel/src/swap/types';
import { SwapReview } from '../../../pages/side-panel/src/swap/SwapReview';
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

  it.each([401, 423, 500, 200])('does not start execution after an invalid support response (%s)', async status => {
    const { paths } = responses(Response.json({ ...support, network: 'wrong' }, { status }));
    expect((await execute()).ok).toBe(false);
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
