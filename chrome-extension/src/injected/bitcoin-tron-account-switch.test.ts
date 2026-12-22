import { base58 } from '@scure/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeepKeyBitcoinWallet } from './bitcoin-wallet-standard';
import { KeepKeyTronProvider } from './tron-provider';
import { stubBrowserEvents } from './test-utils/browserEvents';

vi.mock('./consoleCapture', () => ({ installConsoleCapture: vi.fn() }));
vi.mock('./pageObserver', () => ({ installPageObserver: vi.fn() }));

const bitcoinRows = (address: string) => [{ address, publicKey: '02' + '01'.repeat(32) }];
const tronAddress = (n: number) => base58.encode(Uint8Array.of(0x41, ...new Uint8Array(24).fill(n)));
type Reply = (error: unknown, result?: unknown) => void;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Bitcoin and Tron account invalidation', () => {
  it.each(['standard:connect', 'bitcoin:connect'] as const)(
    'rejects an old %s reply after reconnect',
    async feature => {
      const replies: Reply[] = [];
      const wallet = new KeepKeyBitcoinWallet((_m, _p, _c, reply) => replies.push(reply), 'data:image/png;base64,');
      const pending = wallet.features[feature].connect();
      wallet.resetAccounts();
      const current = wallet.features[feature].connect();
      replies[1](null, bitcoinRows('new'));
      await current;
      replies[0](null, bitcoinRows('old'));
      await expect(pending).rejects.toMatchObject({ code: 4100 });
      expect(wallet.accounts.map(a => a.address)).toEqual(['new']);
    },
  );

  it.each(['tron_requestAccounts', 'tron_accounts', 'tron_getAccount'])(
    'rejects a late %s reply without replacing the new TronWeb address',
    async method => {
      const replies: Reply[] = [];
      const wallet = new KeepKeyTronProvider((_m, _p, _c, reply) => replies.push(reply));
      const pending = wallet.tronLink.request({ method });
      wallet.resetAccounts();
      const current = wallet.tronLink.request({ method: 'tron_requestAccounts' });
      replies[1](null, tronAddress(2));
      await expect(current).resolves.toEqual({ code: 200, message: 'ok' });
      replies[0](null, tronAddress(1));
      await expect(pending).rejects.toMatchObject({ code: 4100 });
      expect(wallet.tronWeb.defaultAddress.base58).toBe(tronAddress(2));
      expect(wallet.tronLink.ready).toBe(true);
    },
  );

  it('disconnects both providers only on an empty account event without fetching a replacement', async () => {
    vi.useFakeTimers();
    stubBrowserEvents();
    const win = Object.assign(new EventTarget(), {
      location: new URL('https://wallet-test.invalid/'),
      navigator: { wallets: { register: vi.fn() } },
      postMessage: vi.fn(),
    });
    const send = (data: unknown, source: unknown = win) =>
      win.dispatchEvent(Object.assign(new Event('message'), { data, source }));
    win.postMessage.mockImplementation(({ type, requestId, requestInfo }) => {
      const source = 'keepkey-content';
      if (type === 'INJECTION_VERIFY') return send({ source, type: 'INJECTION_CONFIRMED', requestId });
      if (type !== 'WALLET_REQUEST') return;
      const result = requestInfo.method === 'bitcoin_connect' ? bitcoinRows('btc-test') : tronAddress(1);
      return send({ source, type: 'WALLET_RESPONSE', requestId, result });
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal('navigator', win.navigator);
    vi.stubGlobal('document', { getElementById: () => null });
    await import('./injected');
    const bitcoin: KeepKeyBitcoinWallet = win.navigator.wallets.register.mock.calls.find(([w]) =>
      w.chains.includes('bitcoin:mainnet'),
    )![0];
    const { tronLink, tronWeb, keepkey } = win as any;
    await bitcoin.features['standard:connect'].connect();
    await tronLink.request({ method: 'tron_requestAccounts' });
    const bitcoinChanged = vi.fn();
    const tronChanged = vi.fn();
    bitcoin.features['standard:events'].on('change', () => {
      throw Error('A broken listener');
    });
    bitcoin.features['standard:events'].on('change', bitcoinChanged);
    tronWeb.on('accountsChanged', tronChanged);
    win.postMessage.mockClear();
    const reset = { type: 'ACCOUNTS_CHANGED', accounts: [] };
    send(reset, {});
    send({ type: 'ACCOUNTS_CHANGED', accounts: ['selected EVM account'] });
    expect(bitcoin.accounts).toHaveLength(1);
    expect(tronLink.tronWeb).toBe(tronWeb);
    expect(tronWeb.defaultAddress.base58).toBe(tronAddress(1));
    send(reset);
    send(reset);
    expect(bitcoinChanged).toHaveBeenCalledOnce();
    expect(bitcoinChanged).toHaveBeenCalledWith({ accounts: [] });
    expect(bitcoin.accounts).toEqual([]);
    expect(tronChanged).toHaveBeenCalledOnce();
    expect(tronChanged).toHaveBeenCalledWith({ address: '' });
    expect(tronWeb.ready).toBe(false);
    expect(tronLink.ready).toBe(false);
    expect(tronWeb.isConnected()).toBe(false);
    expect(tronWeb.defaultAddress).toEqual({ base58: false, hex: false, name: false, type: -1 });
    await expect(tronWeb.trx.getAccount()).rejects.toThrow(/tron_requestAccounts/);
    expect(win.postMessage.mock.calls.every(([message]) => message.isTronLink && !message.message.data.address)).toBe(
      true,
    );

    // Both resolution and rejection preserve provider semantics without
    // copying request data, a returned account or the error into the page log.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const request = () => keepkey.ethereum.request({ method: 'eth_accounts', params: ['private param'] });
    await expect(request()).resolves.toBe(tronAddress(1));
    const error = { code: 4100, message: 'Wallet changed' };
    win.postMessage.mockImplementationOnce(({ requestId }) =>
      send({ source: 'keepkey-content', type: 'WALLET_RESPONSE', requestId, error }),
    );
    await expect(request()).rejects.toMatchObject(error);
    expect(log).not.toHaveBeenCalled();
  });
});
