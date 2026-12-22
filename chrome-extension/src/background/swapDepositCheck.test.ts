import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkSwapDeposit } from './swapDepositCheck';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./chains/rpcFailover', () => ({ withRpcFailoverByNetworkId: rpc }));

const txid = '0x' + 'a'.repeat(64);
const otherHash = '0x' + 'b'.repeat(64);
const from = '0x' + 'c'.repeat(40);
const to = '0x' + 'd'.repeat(40);
const recipient = '11111111111111111111111111111112';
const quoted = 123456789012345678n;
const hex = (amount: bigint) => '0x' + amount.toString(16);
const nearIntents = { depositAddress: to, refundTo: from, recipient, sourceDecimals: 18, destinationDecimals: 9 };
const trackingContext = {
  fromAddress: from,
  toAddress: recipient,
  fromAmountBaseUnits: quoted.toString(),
  nearIntents,
};
const record = {
  txid,
  status: 'pending',
  statusCheck: { checkedAt: 1700000000000 },
  fromCaip: 'eip155:1/slip44:60',
  toCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
  fromChainId: 'ethereum',
  toChainId: 'solana',
  fromAmount: '0.123456789012345678',
  integration: 'nearIntents',
  inboundAddress: to,
  trackingContext,
};
const mined = { blockHash: '0x' + 'e'.repeat(64), blockNumber: '0x1234567', from, to };
const tx = { ...mined, chainId: '0x1', hash: txid, value: hex(quoted - 1n), input: '0x' };
const receipt = { ...mined, status: '0x1', transactionHash: txid };
const send = vi.fn();

beforeEach(() => {
  rpc.mockReset().mockImplementation((_network, operation) => operation({ send }));
  send.mockReset().mockResolvedValueOnce('0x1');
});

describe('manual NEAR Intents ETH deposit verification', () => {
  it('returns the actual transfer even one wei below the order, sending only the hash to mainnet', async () => {
    send.mockResolvedValueOnce(tx).mockResolvedValueOnce(receipt);
    expect(await checkSwapDeposit(record, txid)).toBe('0.123456789012345677');
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc.mock.calls[0][0]).toBe('eip155:1');
    expect(send.mock.calls).toEqual([
      ['eth_chainId', []],
      ['eth_getTransactionByHash', [txid]],
      ['eth_getTransactionReceipt', [txid]],
    ]);
  });

  it('allows a NEAR swapper behind an aggregator and exact hex order units', async () => {
    send.mockResolvedValueOnce({ ...tx, value: hex(100000000000000000n) }).mockResolvedValueOnce(receipt);
    expect(
      await checkSwapDeposit(
        {
          ...record,
          integration: 'shapeshift',
          swapper: 'NEAR Intents',
          status: 'confirming',
          trackingContext: { ...trackingContext, fromAmountBaseUnits: hex(quoted) },
        },
        txid,
      ),
    ).toBe('0.1');
  });

  it.each([
    { txid: otherHash },
    { status: 'completed' },
    { status: 'refunded' },
    { status: 'failed' },
    { status: 'output_detected' },
    { statusCheck: undefined },
    { statusCheck: { ...record.statusCheck, error: 'unavailable' } },
    { error: 'Timed out' },
    { outboundTxid: otherHash },
    { integration: 'nearIntentsV2' },
    { fromChainId: 'base' },
    { toChainId: 'ethereum' },
    { fromCaip: 'eip155:1/erc20:' + from },
    { toCaip: 'solana:devnet/slip44:501' },
    { inboundAddress: from },
    { inboundAddress: '0x' + 'f'.repeat(40) },
    { fromAmount: '0.1234567890123456789' },
    { fromAmount: '1e10' },
    { trackingContext: null },
    { trackingContext: { ...trackingContext, fromAmountBaseUnits: hex(quoted + 1n) } },
    { trackingContext: { ...trackingContext, nearIntents: { ...nearIntents, refundTo: to } } },
    { trackingContext: { ...trackingContext, toAddress: 'not-solana' } },
    { trackingContext: { ...trackingContext, nearIntents: { ...nearIntents, sourceDecimals: 6 } } },
  ])('skips RPC on a mismatched, unavailable or ineligible record %#', async patch => {
    expect(await checkSwapDeposit({ ...record, ...patch }, txid)).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('never sends a malformed or empty transaction ID', async () => {
    for (const id of ['0x', '0x' + '0'.repeat(64), 'invalid', txid + '/path']) {
      expect(await checkSwapDeposit({ ...record, txid: id }, id)).toBeUndefined();
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('stops before sending a hash to the wrong network', async () => {
    send.mockReset().mockResolvedValue('0xa');
    expect(await checkSwapDeposit(record, txid)).toBeUndefined();
    expect(send.mock.calls).toEqual([['eth_chainId', []]]);
  });

  it.each([
    [{ hash: otherHash }, {}],
    [{ chainId: '0x5' }, {}],
    [{ from: to }, {}],
    [{ to: from }, {}],
    [{ input: '0x01' }, {}],
    [{ blockHash: null }, {}],
    [{ blockNumber: null }, {}],
    [{ value: hex(quoted) }, {}],
    [{ value: hex(quoted + 1n) }, {}],
    [{ value: '0x0' }, {}],
    [{ value: '10' }, {}],
    [{ value: 1 }, {}],
    [{}, { status: '0x0' }],
    [{}, { transactionHash: otherHash }],
    [{}, { from: to }],
    [{}, { to: from }],
    [{}, { blockHash: otherHash }],
    [{}, { blockNumber: '0x2' }],
  ])('requires a matching, successful, mined transfer below the order %#', async (transaction, result) => {
    send.mockResolvedValueOnce({ ...tx, ...transaction }).mockResolvedValueOnce({ ...receipt, ...result });
    expect(await checkSwapDeposit(record, txid)).toBeUndefined();
  });

  it('leaves unresolved deposits alone on missing receipts or RPC failures', async () => {
    send.mockResolvedValueOnce(tx).mockResolvedValueOnce(null);
    expect(await checkSwapDeposit(record, txid)).toBeUndefined();
    rpc.mockRejectedValueOnce(new Error('network unavailable'));
    expect(await checkSwapDeposit(record, txid)).toBeUndefined();
  });
});
