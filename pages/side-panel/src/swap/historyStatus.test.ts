import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { refreshHistoryRecord } from './historyStatus';
import { SwapHistoryRow } from './SwapHistory';
import { T } from './theme';
import type { SwapHistoryRecord } from './types';

const pending = {
  id: 'row-a',
  walletId: 'wallet-a',
  deviceId: 'device-a',
  txid: 'deposit-a',
  fromSymbol: 'ETH',
  toSymbol: 'SOL',
  fromAmount: '0.007',
  quotedOutput: '0.54',
  createdAt: 1700000000000,
  updatedAt: 1700000000100,
  status: 'pending' as const,
};
const completed = {
  ...pending,
  status: 'completed' as const,
  receivedOutput: '0.53',
  statusCheck: { checkedAt: 1700000000500 },
};

function respond(data: unknown, status = 200) {
  const sendMessage = vi.fn((_message, reply) => reply({ ok: status === 200, data, status }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  return sendMessage;
}

afterEach(() => vi.unstubAllGlobals());

describe('swap history status', () => {
  it('requests only a status rescan for the selected deposit, preserving the original amount and date', async () => {
    const send = respond({ ...completed, fromAmount: undefined, createdAt: undefined });
    await expect(refreshHistoryRecord(pending)).resolves.toMatchObject(completed);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual({
      type: 'SWAP_REQUEST',
      action: 'status',
      txid: pending.txid,
      rescan: true,
    });
  });

  it.each([
    { status: undefined },
    { txid: 'deposit-b' },
    { walletId: 'wallet-b' },
    { deviceId: 'device-b' },
    { id: 'row-b' },
    { fromAmount: '0.005' },
    { updatedAt: pending.updatedAt - 1 },
    { statusCheck: { checkedAt: pending.updatedAt } },
  ])('ignores a mismatched or older status response %o', async patch => {
    respond({ ...completed, ...patch });
    await expect(
      refreshHistoryRecord({ ...pending, statusCheck: { checkedAt: pending.updatedAt + 1 } }),
    ).resolves.toBeNull();
  });

  it('does not infer failure or re-submit when Desktop cannot find the deposit', async () => {
    const send = respond(null, 404);
    await expect(refreshHistoryRecord(pending)).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  const render = (initial: SwapHistoryRecord) => renderToStaticMarkup(createElement(SwapHistoryRow, { initial, T }));

  it('distinguishes a verified deposit from the order amount without inferring settlement', async () => {
    respond({ ...pending, verifiedDepositAmount: '0.00655' });
    const checked = await refreshHistoryRecord(pending);
    const html = render(checked!);
    expect(html).toContain('0.00655 ETH');
    expect(html).toContain('Deposit below the order amount');
    expect(html).toContain('Do not repeat');
    expect(html).not.toContain('Received');
    expect(render({ ...completed, verifiedDepositAmount: '0.00655' })).not.toContain('Deposit below');
  });

  it('shows the exact amount, creation time, transaction ID and a check action while pending', () => {
    const html = render({ ...pending, receivedOutput: '0.53' });
    expect(html).toContain('0.007 ETH');
    expect(html).toContain(new Date(pending.createdAt).toLocaleString());
    expect(html).toContain(pending.txid);
    expect(html).toContain('Check status');
    expect(html).toContain('Quoted');
    expect(html).not.toContain('Received');
    expect(html).not.toContain('0.53 SOL');
  });

  it('keeps checking for settlement after output confirmation', () => {
    const html = render({ ...completed, status: 'output_confirmed' });
    expect(html).toContain('Check status');
    expect(html).not.toContain('Received');
  });

  it('labels only settled output as received and leaves a missing output as a quote', () => {
    const html = render(completed);
    expect(html).toContain('Received');
    expect(html).toContain('0.53 SOL');
    expect(html).not.toContain('Check status');
    expect(render({ ...completed, receivedOutput: undefined })).toContain('Quoted');
    expect(render({ ...completed, status: 'refunded' })).not.toContain('Received');
  });
});
