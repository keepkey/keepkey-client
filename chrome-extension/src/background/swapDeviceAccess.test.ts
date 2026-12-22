import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('./wallet', () => ({ getSdk: () => ({ getClient: () => ({ getApiKey: () => 'synthetic-key' }) }) }));
vi.mock('@extension/storage', () => ({ keepKeyApiKeyStorage: { getApiKey: async () => 'synthetic-key' } }));
vi.mock('./keepAlive', () => ({ withServiceWorkerKeepAlive: (operation: () => Promise<unknown>) => operation() }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('./chains/rpcFailover', () => ({ withRpcFailoverByNetworkId: rpc }));
import { handleSwapMessage } from './swapHandler';
import { ethDepositReserve } from './swapDepositCheck';
import { swapExecutionParams } from '../../../pages/side-panel/src/swap/swapExecution';
import type { UiAsset, SwapQuote } from '../../../pages/side-panel/src/swap/types';

afterEach(() => vi.unstubAllGlobals());

describe('swap execution balance refusal', () => {
  const params = {
    quoteId: 'desktop-issued-quote',
    fromChainId: 'ethereum',
    fromCaip: 'eip155:1/slip44:60',
    toChainId: 'solana',
    integration: 'nearIntents',
    amount: '0.0166',
    relayTx: { to: '0xdeposit', data: '0x', value: '16600000000000000', chainId: 1 },
  };
  const details =
    'Insufficient ETH for Relay transaction: need 0.01705 (0.0166 value + 0.00045 gas), have 0.0167. ' +
    'If you used MAX, your balance may have changed — go back and re-enter MAX with your current balance.';
  const refusal = { error: 'Swap API error', details };

  const depositOrder = {
    ...params,
    fromAddress: '0xsender',
    toAddress: 'recipient',
    toCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
    relayTx: { ...params.relayTx, isDepositChannel: true },
  };

  async function quoteDeposit(fields: object, order = depositOrder) {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: { quoteId: order.quoteId, quoteExpiresAt: Date.now() + 30000, relayTx: order.relayTx, ...fields },
        }),
      )
      .mockResolvedValueOnce(Response.json(refusal, { status: 502 }));
    vi.stubGlobal('fetch', fetcher);
    const result = await handleSwapMessage({ action: 'quote', params: order }, []);
    return { result, fetcher };
  }

  const account = (balance: bigint, over: object = {}) =>
    rpc.mockReset().mockImplementation((_network, operation) =>
      operation({
        send: async () => '0x1',
        getBalance: async () => balance,
        getTransactionCount: async () => 4,
        getFeeData: async () => ({ maxFeePerGas: 1_000_000_000n }),
        ...over,
      }),
    );
  const needed = 16_600_000_000_000_000n + ethDepositReserve(1_000_000_000n);

  it('lets an older Desktop execute once when the balance rules out trimming', async () => {
    account(needed);
    const { result, fetcher } = await quoteDeposit({});
    expect(result.ok).toBe(true);
    await handleSwapMessage({ action: 'execute', params: depositOrder }, []);
    expect(rpc.mock.calls[0][0]).toBe('eip155:1');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[1][1].body).relayTx.value).toBe(depositOrder.relayTx.value);
    expect((await handleSwapMessage({ action: 'execute', params: depositOrder }, [])).status).toBe(409);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['one wei short', needed - 1n, {}, {}, 'insufficient_swap_balance'],
    ['the refunded order', 16_700_000_000_000_000n, {}, {}, 'insufficient_swap_balance'],
    ['a malformed guarantee', needed - 1n, {}, { exactEvmDepositValue: 'true' }, 'insufficient_swap_balance'],
    ['an empty signed review', needed - 1n, {}, { oneClickReview: {} }, 'insufficient_swap_balance'],
    [
      'a fee spike',
      needed,
      { getFeeData: async () => ({ maxFeePerGas: 9_000_000_000n }) },
      {},
      'insufficient_swap_balance',
    ],
    ['a pending send', needed, { getTransactionCount: async (_: string, tag: string) => (tag === 'pending' ? 5 : 4) }],
    ['the wrong network', needed, { send: async () => '0x2105' }],
    ['no fee data', needed, { getFeeData: async () => ({ maxFeePerGas: null, gasPrice: null }) }],
    ['no balance', needed, { getBalance: async () => Promise.reject(new Error('offline')) }],
  ] as [string, bigint, object, object?, string?][])(
    'never sends the order to an older Desktop with %s',
    async (_name, balance, over, fields = {}, kind = undefined) => {
      account(balance, over);
      const { fetcher } = await quoteDeposit(fields);
      const result = await handleSwapMessage({ action: 'execute', params: depositOrder }, []);
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect(result.kind).toBe(kind);
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it('reserves for a quoted gas limit and fee above the defaults', () => {
    expect(ethDepositReserve(null)).toBe(900_000_000_000_000n);
    expect(ethDepositReserve(1n, { gasLimit: '300000', maxFeePerGas: '0x174876e800' })).toBe(60_000_000_000_000_000n);
  });

  it('does not allow an older Desktop to trim a deposit on another chain or take a flag from the panel', async () => {
    const { result, fetcher } = await quoteDeposit(
      {},
      { ...depositOrder, fromCaip: 'eip155:8453/slip44:60', relayTx: { ...depositOrder.relayTx, chainId: 8453 } },
    );
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      error: 'Desktop cannot guarantee the quoted deposit amount.',
    });
    const attempt = await handleSwapMessage(
      { action: 'execute', params: { ...depositOrder, exactEvmDepositValue: true } },
      [],
    );
    expect(attempt.ok).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    { exactEvmDepositValue: true },
    { oneClickReview: { orderId: 'signed' } },
    { nearOrderReview: { orderId: 'signed' } },
  ])('retains one exact deposit lease from Desktop %j', async fields => {
    const { result, fetcher } = await quoteDeposit(fields);
    expect(result.ok).toBe(true);
    const attempt = () => handleSwapMessage({ action: 'execute', params: depositOrder }, []);
    expect(await attempt()).toMatchObject({ kind: 'insufficient_swap_balance' });
    expect(await attempt()).toMatchObject({ ok: false, status: 409 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    { exactEvmDepositValue: true, minAmountIn: '0.01660001' },
    { exactEvmDepositValue: true, relayTx: { ...depositOrder.relayTx, value: '16150110572293760' } },
    { exactEvmDepositValue: true, netFromAmount: '0.01615' },
    { exactEvmDepositValue: true, quoteExpiresAt: 10 },
  ])('fails closed on unsupported or mismatched deposit %j', async fields => {
    const { result } = await quoteDeposit(fields);
    expect(result.ok).toBe(false);
  });

  it.each([{ amount: '0.016' }, { fromEvmAddressIndex: 1 }, { isMax: true }])(
    'requires a new lease for a changed deposit %j',
    async patch => {
      const { fetcher } = await quoteDeposit({ exactEvmDepositValue: true });
      const result = await handleSwapMessage({ action: 'execute', params: { ...depositOrder, ...patch } }, []);
      expect(result.ok).toBe(false);
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  async function execute(response: Response, overrides: object = {}) {
    const fetcher = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetcher);
    const result = await handleSwapMessage({ action: 'execute', params: { ...params, ...overrides } }, []);
    expect(fetcher).toHaveBeenCalledOnce();
    return result;
  }

  it('recognizes the native ETH refusal before signing without returning wallet or provider details', async () => {
    expect(await execute(Response.json(refusal, { status: 502 }))).toEqual({
      ok: false,
      status: 502,
      kind: 'insufficient_swap_balance',
      error: 'Not enough ETH for the swap and network fee. Reduce the amount and get a new quote.',
    });
  });

  it('allows for independently truncated six-place ETH amounts', async () => {
    const rounded = { ...refusal, details: details.replace('0.01705', '0.017051').replace('0.0167', '0.017051') };
    const result = await execute(Response.json(rounded, { status: 502 }), {
      relayTx: { ...params.relayTx, value: '16600900000000000' },
    });
    expect(result.kind).toBe('insufficient_swap_balance');
  });

  it.each([
    { fromCaip: 'eip155:1/erc20:0xtoken' },
    { fromChainId: 'base' },
    { relayTx: { ...params.relayTx, chainId: 8453 } },
    { relayTx: { ...params.relayTx, value: '17000000000000000' } },
    { relayTx: { ...params.relayTx, value: 'invalid' } },
    { relayTx: undefined },
    { isMax: true },
  ])('keeps a mismatched execution uncertain: %j', async overrides => {
    const result = await execute(Response.json(refusal, { status: 502 }), overrides);
    expect(result.kind).toBe('broadcast_unknown');
  });

  it.each([
    [500, refusal],
    [408, refusal],
    [502, { ...refusal, error: 'Broadcast failed' }],
    [502, { ...refusal, txid: '0xtransaction' }],
    [502, { ...refusal, details: 'Insufficient ETH for Relay transaction' }],
    [502, { ...refusal, details: 'Broadcast failed: ' + details }],
    [502, { ...refusal, details: details + ' other details' }],
    [502, { ...refusal, details: details.replace('0.0167', '0.1') }],
    [502, { ...refusal, details: details.replace('0.00045', '0.0001') }],
    [502, { ...refusal, details: details.replace('0.0167', '0.0167001') }],
    [502, { ...refusal, details: {} }],
    [502, null],
  ] as const)('keeps other or malformed errors uncertain (%i, case %#)', async (status, body) => {
    const result = await execute(Response.json(body, { status }));
    expect(result).toMatchObject({ ok: false, status, kind: 'broadcast_unknown' });
    expect(result.error).not.toContain('0.0166');
  });

  it('keeps a lost response uncertain and never retries', async () => {
    const fetcher = vi.fn().mockRejectedValue(new DOMException(details, 'TimeoutError'));
    vi.stubGlobal('fetch', fetcher);
    const result = await handleSwapMessage({ action: 'execute', params }, []);
    expect(result).toMatchObject({ ok: false, status: 0, kind: 'broadcast_unknown' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('swap quote device access', () => {
  it.each([false, true])('status reads explicitly refresh Desktop tracking (manual rescan=%s)', async rescan => {
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ status: 'pending' }));
    vi.stubGlobal('fetch', fetcher);
    await handleSwapMessage({ action: 'status', txid: '0xtest', rescan }, []);
    expect(fetcher.mock.calls[0][0]).toBe(
      `http://localhost:1646/api/v1/swaps/0xtest?refresh=true${rescan ? '&rescan=true' : ''}`,
    );
    expect(fetcher.mock.calls[0][1].cache).toBe('no-store');
  });
  it('carries the Desktop-issued quote identity and reviewed transaction through execute', async () => {
    const from: UiAsset = {
      asset: 'BASE.ETH',
      caip: 'eip155:8453/slip44:60',
      chainId: 'base',
      decimals: 18,
      symbol: 'ETH',
      name: 'Ethereum',
      chainFamily: 'evm',
      color: 'blue',
    };
    const to: UiAsset = { ...from, asset: 'ETH.ETH', caip: 'eip155:1/slip44:60', chainId: 'ethereum' };
    const quote: SwapQuote = {
      quoteId: 'desktop-issued-quote',
      expectedOutput: '0.0062',
      minimumOutput: '0.006',
      memo: '',
      inboundAddress: '0xdeposit',
      slippageBps: 300,
      fees: { affiliate: '0', outbound: '0', totalBps: 30 },
      estimatedTime: 3,
      integration: 'relay',
      relayTx: { to: '0xdeposit', data: '0x49290c1c', value: '6315000000000000', chainId: 8453 },
    };
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      Response.json({ data: { txid: 'test-only' } }),
    );
    vi.stubGlobal('fetch', fetcher);
    await handleSwapMessage({ action: 'execute', params: swapExecutionParams(from, to, '0.006315', quote) }, []);
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toMatchObject({
      quoteId: 'desktop-issued-quote',
      amount: '0.006315',
      fromCaip: from.caip,
      toCaip: to.caip,
      relayTx: quote.relayTx,
    });
  });
  it('shows the specific Desktop quote refusal instead of hiding it behind Swap API error', async () => {
    const details = 'This Relay quote describes a different Relay order than the deposit it asks you to sign.';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'Swap API error', details }, { status: 502 })),
    );
    expect(await handleSwapMessage({ action: 'assets' }, [])).toEqual({ ok: false, status: 502, error: details });
  });
  it('retains a useful generic error when Desktop has no string detail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'Swap API error', details: {} }, { status: 502 })),
    );
    expect(await handleSwapMessage({ action: 'assets' }, [])).toEqual({
      ok: false,
      status: 502,
      error: 'Swap API error',
    });
  });
  it.each([
    { isMax: false, foreground: false, access: 'cached' },
    { isMax: true, foreground: false, access: 'cached' },
    { isMax: false, foreground: true, access: 'cached' },
    { isMax: true, foreground: true, access: 'foreground' },
    { isMax: undefined, foreground: true, access: 'cached' },
    { isMax: 'true', foreground: true, access: 'cached' },
  ])('requires explicit foreground MAX to allow a device prompt: %j', async ({ isMax, foreground, access }) => {
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      Response.json({ data: { expectedOutput: '1' } }),
    );
    vi.stubGlobal('fetch', fetcher);
    await handleSwapMessage(
      {
        action: 'quote',
        foreground,
        params: {
          fromCaip: 'synthetic:from',
          toCaip: 'synthetic:to',
          fromAddress: 'from',
          toAddress: 'to',
          amount: '1',
          isMax,
        },
      },
      [],
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]).toMatchObject({ headers: { 'X-KeepKey-Device-Access': access } });
    const body = JSON.parse(fetcher.mock.calls[0][1].body as string);
    if (isMax === true) expect(body.isMax).toBe(true);
    else expect(Object.hasOwn(body, 'isMax')).toBe(false);
  });
});
