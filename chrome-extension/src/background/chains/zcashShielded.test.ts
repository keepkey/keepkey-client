import { beforeEach, describe, expect, it, vi } from 'vitest';

const desktop = vi.hoisted(() => vi.fn(async () => ({ txid: 't' })));
vi.mock('./moneroHandler', () => ({ desktop }));
vi.mock('@extension/storage', () => ({ requestStorage: { addEvent: async () => true } }));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });

const { handleZcashShielded } = await import('./zcashShielded');
const yes = async () => ({ success: true });
const no = async () => ({ success: false });

describe('shielded Zcash for apps', () => {
  beforeEach(() => desktop.mockClear());

  it('asks Desktop nothing when the user declines, for reads and spends', async () => {
    for (const [m, p] of [
      ['shielded_balance', []],
      ['unshield', [{ recipient: 't1x', amount: 5 }]],
    ] as const) {
      await expect(handleZcashShielded(m, [...p], { siteUrl: 'https://a' }, no)).rejects.toThrow(/denied/);
    }
    expect(desktop).not.toHaveBeenCalled();
  });

  it('maps unshield and shield to their Desktop routes', async () => {
    await handleZcashShielded('unshield', [{ recipient: 't1x', amount: 5 }], {}, yes);
    await handleZcashShielded('shield', [{ amount: 7 }], {}, yes);
    expect(desktop.mock.calls).toEqual([
      ['/api/zcash/shielded/deshield', { recipient: 't1x', amount: 5 }],
      ['/api/zcash/shielded/shield', { amount: 7 }],
    ]);
  });

  it('refuses fractional (ZEC instead of zatoshi) amounts before asking', async () => {
    await expect(handleZcashShielded('shield', [{ amount: 0.5 }], {}, yes)).rejects.toThrow(/zatoshis/);
    expect(desktop).not.toHaveBeenCalled();
  });
});
