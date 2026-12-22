import { base58 } from '@scure/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeepKeySolanaProvider } from './solana-provider';
import { KeepKeySolanaWallet } from './solana-wallet-standard';
import { stubBrowserEvents } from './test-utils/browserEvents';

vi.mock('./consoleCapture', () => ({ installConsoleCapture: vi.fn() }));
vi.mock('./pageObserver', () => ({ installPageObserver: vi.fn() }));

const a = base58.encode(new Uint8Array(32).fill(5));
const b = base58.encode(new Uint8Array(32).fill(8));
type Reply = (error: unknown, value?: unknown) => void;

function setup() {
  const device = { address: a };
  const rpc = vi.fn((method: string, _params: unknown[], _chain: string, reply: Reply) => {
    if (method === 'solana_connect') return reply(null, device.address);
    if (method === 'solana_getAccounts') return reply(null, [{ address: device.address }]);
    if (method === 'solana_disconnect') return reply(null, true);
    throw new Error('Unexpected request: ' + method);
  });
  const legacy = new KeepKeySolanaProvider(rpc);
  const standard = new KeepKeySolanaWallet(rpc);
  const connect = async () => {
    const { publicKey } = await legacy.connect();
    const { accounts } = await standard.features['standard:connect'].connect();
    return [publicKey.toBase58(), accounts[0].address];
  };
  return { device, rpc, standard, legacy, connect };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Solana wallet changes', () => {
  it('does not auto-connect or use a site-cached address, including after disconnect', async () => {
    const storage = { getItem: vi.fn(() => JSON.stringify({ address: b })), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    const { device, legacy, standard, connect, rpc } = setup();
    expect(rpc).not.toHaveBeenCalled();
    expect(await connect()).toEqual([a, a]);
    await legacy.disconnect();
    await standard.features['standard:disconnect'].disconnect();
    device.address = b;
    expect(await connect()).toEqual([b, b]);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('rechecks both providers on explicit connect if a tab missed the switch event', async () => {
    const { device, legacy, standard, connect } = setup();
    const change = vi.fn();
    standard.features['standard:events'].on('change', change);
    const accountChanged = vi.fn();
    legacy.on('accountChanged', accountChanged);
    await connect();
    const previousAccount = standard.accounts[0];
    const previousKey = legacy.publicKey;
    expect(await connect()).toEqual([a, a]);
    expect(legacy.publicKey).toBe(previousKey);
    expect(standard.accounts[0]).toBe(previousAccount);
    expect(change).toHaveBeenCalledOnce();
    device.address = b;
    expect(await connect()).toEqual([b, b]);
    expect(change).toHaveBeenCalledTimes(2);
    expect(accountChanged).toHaveBeenCalledWith(legacy.publicKey);
    await expect(
      standard.features['solana:signMessage'].signMessage({ message: new Uint8Array(), account: previousAccount }),
    ).rejects.toThrow(/account unavailable/);
    await expect(standard.features['solana:signIn'].signIn({ address: a })).rejects.toThrow(/account unavailable/);
  });

  it('ignores delayed account replies from before a device switch', async () => {
    const { device, legacy, standard, connect, rpc } = setup();
    const replies: Reply[] = [];
    const defer = (_m: string, _p: unknown[], _c: string, reply: Reply) => {
      replies.push(reply);
    };
    rpc.mockImplementationOnce(defer).mockImplementationOnce(defer);
    const oldLegacy = legacy.connect();
    const oldStandard = standard.features['standard:connect'].connect();
    legacy.resetAccounts();
    standard.resetAccounts();
    device.address = b;
    expect(await connect()).toEqual([b, b]);
    replies[0](null, a);
    replies[1](null, [{ address: a }]);
    await expect(oldLegacy).rejects.toThrow(/wallet changed/);
    await expect(oldStandard).rejects.toThrow(/wallet changed/);
    expect(legacy.publicKey?.toBase58()).toBe(b);
    expect(standard.accounts[0].address).toBe(b);
  });

  it('rejects stale message replies and keeps the original account on a submission receipt', async () => {
    const { legacy, standard, connect, rpc } = setup();
    await connect();
    const account = standard.accounts[0];
    rpc.mockImplementationOnce((_m, _p, _c, reply) => {
      standard.resetAccounts();
      reply(null, []);
    });
    await expect(
      standard.features['solana:signMessage'].signMessage({ message: new Uint8Array(), account }),
    ).rejects.toThrow(/wallet changed/);
    rpc.mockImplementationOnce((_m, _p, _c, reply) => {
      legacy.resetAccounts();
      reply(null, 'submitted');
    });
    const receipt = await legacy.signAndSendTransaction({ serialize: () => new Uint8Array() });
    expect(receipt.publicKey.toBase58()).toEqual(a);
    expect(receipt.signature).toEqual('submitted');
    expect(legacy.publicKey).toBeNull();
  });

  it('keeps multi-account selection and only falls back to a new RPC on older backgrounds', async () => {
    const { standard, rpc } = setup();
    const { connect } = standard.features['standard:connect'];
    rpc.mockImplementationOnce((_m, _p, _c, reply) => reply(null, [{ address: a }, { address: b }]));
    expect((await connect()).accounts.map(x => x.address)).toEqual([a, b]);
    rpc.mockImplementationOnce((_m, _p, _c, reply) => reply({ code: 4100, message: 'Connect again' }));
    await expect(connect()).rejects.toMatchObject({ code: 4100 });
    expect(standard.accounts).toEqual([]);
    rpc.mockImplementationOnce((_m, _p, _c, reply) => reply({ code: 4200 }));
    expect((await connect()).accounts.map(x => x.address)).toEqual([a]);
  });

  it('relays a worker reset to both live providers without disclosing or requesting the next account', async () => {
    vi.useFakeTimers();
    stubBrowserEvents();
    const win = Object.assign(new EventTarget(), {
      location: new URL('https://example.invalid/'),
      navigator: { wallets: [] as Array<(api: { register: (wallet: KeepKeySolanaWallet) => void }) => void> },
      postMessage: vi.fn(),
    });
    const send = (data: unknown, source: unknown = win) =>
      win.dispatchEvent(Object.assign(new Event('message'), { data, source }));
    win.postMessage.mockImplementation(({ type, requestId, requestInfo }) => {
      const source = 'keepkey-content';
      if (type === 'INJECTION_VERIFY') return send({ source, type: 'INJECTION_CONFIRMED', requestId });
      const result = requestInfo.method === 'solana_connect' ? a : [{ address: a }];
      return send({ source, type: 'WALLET_RESPONSE', requestId, result });
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal('navigator', win.navigator);
    vi.stubGlobal('document', {
      currentScript: { dataset: { masking: JSON.stringify({ enablePhantomMasking: true }) } },
      getElementById: () => null,
    });
    await import('./injected');
    const legacy = (win as typeof win & { solana: KeepKeySolanaProvider }).solana;
    const register = vi.fn();
    win.navigator.wallets[0]({ register });
    const standard = register.mock.calls[0][0] as KeepKeySolanaWallet;
    await legacy.connect();
    await standard.features['standard:connect'].connect();
    const disconnected = vi.fn();
    legacy.on('disconnect', disconnected);
    const change = vi.fn();
    standard.features['standard:events'].on('change', change);
    win.postMessage.mockClear();
    const reset = { type: 'ACCOUNTS_CHANGED', accounts: [] };
    send(reset, {});
    send({ type: 'ACCOUNTS_CHANGED', accounts: ['selected EVM account'] });
    expect(legacy.isConnected).toBe(true);
    expect(standard.accounts).toHaveLength(1);
    send(reset);
    send(reset);
    expect(legacy.publicKey).toBeNull();
    expect(disconnected).toHaveBeenCalledOnce();
    expect(standard.accounts).toEqual([]);
    expect(change).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ accounts: [] }));
    expect(win.postMessage).not.toHaveBeenCalled();
  });
});
