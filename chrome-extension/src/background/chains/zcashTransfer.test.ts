import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  build: vi.fn(),
  sign: vi.fn(),
  broadcast: vi.fn(),
  events: new Map<string, any>(),
}));

vi.mock('./buildViaDesktop', () => ({ buildViaDesktop: m.build }));
vi.mock('../fetchUtils', () => ({ broadcastViaPioneer: m.broadcast }));
vi.mock('../wallet', () => ({ getSdk: () => ({}), getPubkeys: () => [], signViaVault: m.sign }));
vi.mock('@extension/storage', () => ({
  requestStorage: {
    addEvent: async (e: any) => (m.events.set(e.id, e), true),
    getEventById: async (id: string) => m.events.get(id),
    updateEventById: async () => true,
  },
}));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });

const { handleZcashRequest } = await import('./zcashHandler');

// What Desktop's builder returns for a transparent send: the Nu7 plan, unchanged through to signing.
const plan = {
  coin: 'Zcash',
  zcashTransparent: true,
  version: 6,
  inputs: [{ txid: 'aa' }],
  outputs: [{ amount: '1' }],
};
const send = (approve: () => Promise<any>) =>
  handleZcashRequest(
    'transfer',
    [{ recipient: 't1Lz5sUzNoMBWmq8qk1zS4q5A54RgF5e4Ua', amount: '0.001' }],
    {},
    '',
    null,
    approve,
  );

describe('Zcash transfer (extension Send)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.build.mockResolvedValue({ signRoute: '/utxo/sign-transaction', signBody: plan, summary: { symbol: 'ZEC' } });
    m.sign.mockResolvedValue({ serializedTx: '0600' });
    m.broadcast.mockResolvedValue('txid-1');
  });

  it('builds in Desktop, signs exactly that build after approval, then broadcasts', async () => {
    expect(await send(async () => ({ success: true }))).toBe('txid-1');
    expect(m.build.mock.calls[0][1]).toBe('bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133');
    expect(m.sign).toHaveBeenCalledWith('/utxo/sign-transaction', plan);
    expect(m.broadcast).toHaveBeenCalledWith('bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133', '0600');
  });

  it('signs and broadcasts nothing when the user declines', async () => {
    await expect(send(async () => ({ success: false }))).rejects.toThrow(/denied/);
    expect(m.sign).not.toHaveBeenCalled();
    expect(m.broadcast).not.toHaveBeenCalled();
  });
});
