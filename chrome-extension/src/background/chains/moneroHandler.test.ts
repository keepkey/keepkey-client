import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  events: new Map<string, any>(),
  calls: [] as Array<{ path: string; method: string; body?: any }>,
}));

vi.mock('../wallet', () => ({ getSdk: () => ({ getClient: () => ({ getApiKey: () => 'paired-key' }) }) }));
vi.mock('@extension/storage', () => ({
  requestStorage: {
    addEvent: async (e: any) => (m.events.set(e.id, e), true),
    getEventById: async (id: string) => m.events.get(id),
    updateEventById: async () => true,
  },
}));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });

const { handleMoneroRequest, formatXmr } = await import('./moneroHandler');

// Synthetic, public-format address (nobody's wallet).
const RECIPIENT = '4' + 'A'.repeat(94);
const REVIEW = {
  prepareId: 'cd'.repeat(16),
  recipient: RECIPIENT,
  amountAtomic: '1500000000000',
  feeAtomic: '30000000',
  changeAtomic: '0',
  totalAtomic: '1500030000000',
  inputCount: 1,
  outputs: [],
};

/** Desktop's answers by route; `off` makes every route answer the way a build with XMR off does. */
function desktop({ off = false } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: any) => {
      const path = new URL(url).pathname;
      m.calls.push({ path, method: init.method, body: init.body && JSON.parse(init.body) });
      expect(init.headers.Authorization).toBe('Bearer paired-key');
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (off) return reply(501, { error: 'Monero is not enabled in this KeepKey Desktop build' });
      if (path === '/monero/address') return reply(200, { address: RECIPIENT, minor: 0 });
      if (path === '/monero/status') return reply(200, { available: true, balanceAtomic: '5' });
      if (path === '/monero/prepare-send') return reply(200, REVIEW);
      if (path === '/monero/send') return reply(200, { txid: 'ef'.repeat(32) });
      return reply(404, { error: 'Not found' });
    }),
  );
}

const transfer = (approve: () => Promise<any>, params: any = { address: RECIPIENT, amountAtomic: '1500000000000' }) =>
  handleMoneroRequest('transfer', [params], {}, '', null, approve);

describe('Monero (extension, through KeepKey Desktop)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.events.clear();
    m.calls.length = 0;
  });

  it('formats atomic units as XMR without losing digits', () => {
    expect(formatXmr('1500030000000')).toBe('1.50003 XMR');
    expect(formatXmr('1')).toBe('0.000000000001 XMR');
    expect(formatXmr('2000000000000')).toBe('2 XMR');
  });

  it('request_accounts returns the primary address from Desktop', async () => {
    desktop();
    expect(await handleMoneroRequest('request_accounts', [], {}, '', null, vi.fn())).toEqual([RECIPIENT]);
    expect(m.calls).toEqual([{ path: '/monero/address', method: 'POST', body: { minor: 0 } }]);
  });

  it('get_status passes Desktop status through', async () => {
    desktop();
    expect(await handleMoneroRequest('get_status', [], {}, '', null, vi.fn())).toEqual({
      available: true,
      balanceAtomic: '5',
    });
    expect(m.calls).toEqual([{ path: '/monero/status', method: 'GET', body: undefined }]);
  });

  it('shows the prepared review for approval, then sends exactly that prepareId', async () => {
    desktop();
    const approve = vi.fn(async () => ({ success: true }));
    expect(await transfer(approve)).toBe('ef'.repeat(32));
    expect(m.calls.map(c => c.path)).toEqual(['/monero/prepare-send', '/monero/send']);
    expect(m.calls[0].body).toEqual({ address: RECIPIENT, amountAtomic: '1500000000000' });
    expect(m.calls[1].body).toEqual({ prepareId: REVIEW.prepareId });
    expect(approve).toHaveBeenCalledTimes(1);
    const [event] = [...m.events.values()];
    expect(event.chain).toBe('monero');
    expect(event.unsignedTx.operations).toEqual([
      { op: 'To', summary: RECIPIENT },
      { op: 'Amount', summary: '1.5 XMR' },
      { op: 'Network fee', summary: '0.00003 XMR' },
      { op: 'Total', summary: '1.50003 XMR' },
    ]);
  });

  it('sends nothing when the user declines', async () => {
    desktop();
    await expect(transfer(async () => ({ success: false }))).rejects.toThrow(/denied/);
    expect(m.calls.map(c => c.path)).toEqual(['/monero/prepare-send']);
  });

  it('max sends no amount', async () => {
    desktop();
    await transfer(async () => ({ success: true }), { address: RECIPIENT, max: true });
    expect(m.calls[0].body).toEqual({ address: RECIPIENT, max: true });
  });

  it('refuses a malformed transfer before calling Desktop', async () => {
    desktop();
    await expect(transfer(vi.fn(), { address: RECIPIENT, amountAtomic: '1', max: true })).rejects.toThrow(/address/);
    await expect(transfer(vi.fn(), { address: RECIPIENT, amountAtomic: 1 })).rejects.toThrow(/address/);
    expect(m.calls).toEqual([]);
  });

  it("with Monero off in Desktop, every method carries Desktop's refusal and nothing is approved", async () => {
    desktop({ off: true });
    const approve = vi.fn();
    for (const method of ['request_accounts', 'get_status']) {
      await expect(handleMoneroRequest(method, [], {}, '', null, approve)).rejects.toMatchObject({
        code: 4200,
        message: 'Monero is not enabled in this KeepKey Desktop build',
      });
    }
    await expect(transfer(approve)).rejects.toMatchObject({ code: 4200 });
    expect(approve).not.toHaveBeenCalled();
    expect(m.events.size).toBe(0);
    expect(m.calls.map(c => c.path)).not.toContain('/monero/send');
  });
});
