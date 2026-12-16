import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearWalletStorage, watchPanelWallet } from './panelWallet';
import { deviceReadout } from './components/v2/DeviceReadout';

const sender = { id: 'extension' };
const sendMessage = vi.fn();
const statusRequest = { type: 'GET_KEEPKEY_STATE' };
const listeners = new Set<(message: unknown, from: chrome.runtime.MessageSender) => void>();
const deliver = (message: unknown, from: chrome.runtime.MessageSender = sender) =>
  listeners.forEach(listener => listener(message, from));

beforeEach(() => {
  sendMessage.mockReset();
  vi.stubGlobal('chrome', {
    runtime: {
      id: sender.id,
      sendMessage,
      onMessage: {
        addListener: listeners.add.bind(listeners),
        removeListener: listeners.delete.bind(listeners),
      },
    },
  });
});
afterEach(() => {
  listeners.clear();
  vi.unstubAllGlobals();
});

describe('initial panel state', () => {
  const paired = { state: 5, connection: { devicePresent: true, deviceLocked: false } };

  it('subscribes before reading a warm worker once, without initiating wallet access', async () => {
    const update = vi.fn();
    sendMessage.mockImplementationOnce(() => {
      expect(listeners.size).toBe(1);
      return Promise.resolve(paired);
    });
    watchPanelWallet(update);
    expect(update).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(update.mock.calls).toEqual([[{ keepkeyState: 5, devicePresent: true, deviceLocked: false }]]);
    expect(sendMessage.mock.calls).toEqual([[statusRequest]]);
    deliver({ type: 'KEEPKEY_STATE_CHANGED', state: 5, connection: { devicePresent: false } });
    expect(update.mock.calls[1]).toEqual([null]);
  });

  it('keeps the panel loading while a worker is switching wallets', async () => {
    const update = vi.fn();
    sendMessage.mockResolvedValueOnce({ state: 0 });
    watchPanelWallet(update);
    await Promise.resolve();
    expect(update).toHaveBeenCalledWith({ keepkeyState: 0, devicePresent: false, deviceLocked: false });
    deliver({ type: 'KEEPKEY_STATE_CHANGED', ...paired });
    expect(update).toHaveBeenLastCalledWith({ keepkeyState: 5, devicePresent: true, deviceLocked: false });
  });

  it('ignores a late snapshot after an identity change even before the replacement is ready', async () => {
    const update = vi.fn();
    sendMessage.mockResolvedValueOnce(paired);
    watchPanelWallet(update);
    deliver({ type: 'WALLET_IDENTITY_CHANGED', mismatch: true });
    await Promise.resolve();
    expect(update.mock.calls).toEqual([[null, true]]);
  });

  it('ignores a late snapshot after a newer status or an unsubscribe', async () => {
    const update = vi.fn();
    sendMessage.mockResolvedValue(paired);
    const unsubscribe = watchPanelWallet(update);
    deliver({ type: 'KEEPKEY_STATE_CHANGED', state: 6, connection: { devicePresent: true, deviceLocked: true } });
    await Promise.resolve();
    unsubscribe();
    const remove = watchPanelWallet(update);
    remove();
    await Promise.resolve();
    expect(update.mock.calls).toEqual([[{ keepkeyState: 6, devicePresent: true, deviceLocked: true }]]);
  });

  it('waits for a trusted update after a missing, invalid or interrupted reply', async () => {
    sendMessage.mockResolvedValueOnce(null).mockResolvedValueOnce({ state: '5' }).mockRejectedValueOnce(new Error());
    for (let i = 0; i < 3; i++) {
      const update = vi.fn();
      const unsubscribe = watchPanelWallet(update);
      await Promise.resolve();
      expect(update).not.toHaveBeenCalled();
      deliver({ type: 'KEEPKEY_STATE_CHANGED', ...paired });
      expect(update).toHaveBeenCalledTimes(1);
      unsubscribe();
    }
  });
});

describe('wallet changes in a mounted panel', () => {
  it('invalidates the old session even when both devices report the same state in one tick', () => {
    const update = vi.fn();
    const unsubscribe = watchPanelWallet(update);
    const paired = {
      type: 'KEEPKEY_STATE_CHANGED',
      state: 5,
      connection: { deviceLocked: false, devicePresent: true },
    };
    deliver(paired);
    deliver({ type: 'WALLET_IDENTITY_CHANGED' });
    deliver({ type: 'BALANCES_UPDATED' });
    deliver({ type: 'ASSET_CONTEXT_UPDATED' });
    expect(update).toHaveBeenLastCalledWith(null, false);
    deliver(paired);
    expect(update.mock.calls).toEqual([
      [{ keepkeyState: 5, deviceLocked: false, devicePresent: true }],
      [null, false],
      [{ keepkeyState: 5, deviceLocked: false, devicePresent: true }],
    ]);
    unsubscribe();
    deliver({ type: 'WALLET_IDENTITY_CHANGED' });
    expect(update).toHaveBeenCalledTimes(3);
    expect(sendMessage.mock.calls).toEqual([[statusRequest]]);
  });

  it('waits for trusted worker status and accepts a locked replacement without requesting access', () => {
    const update = vi.fn();
    watchPanelWallet(update);
    deliver({ type: 'WALLET_IDENTITY_CHANGED' });
    const paired = { type: 'KEEPKEY_STATE_CHANGED', state: 5 };
    deliver(paired, { id: 'other' });
    deliver(paired, { ...sender, tab: { id: 2 } as chrome.tabs.Tab });
    deliver({ type: 'KEEPKEY_STATE_CHANGED', state: '5' });
    deliver({ type: 'KEEPKEY_STATE_CHANGED', state: 6, connection: { deviceLocked: true, devicePresent: true } });
    expect(update.mock.calls).toEqual([[null, false], [{ keepkeyState: 6, deviceLocked: true, devicePresent: true }]]);
    expect(sendMessage.mock.calls).toEqual([[statusRequest]]);
  });

  it('drops the old QR on device loss even when Desktop stays paired and serving the portfolio', () => {
    const update = vi.fn();
    watchPanelWallet(update);
    const paired = { type: 'KEEPKEY_STATE_CHANGED', state: 5 };
    deliver({ ...paired, connection: { devicePresent: true } });
    deliver({ ...paired, connection: { devicePresent: false } });
    deliver({ ...paired, connection: { devicePresent: false } });
    deliver({ ...paired, connection: { devicePresent: true } });
    const online = { keepkeyState: 5, deviceLocked: false, devicePresent: true };
    const watch = { ...online, devicePresent: false };
    expect(update.mock.calls).toEqual([[online], [null], [watch], [watch], [online]]);
    expect(sendMessage.mock.calls).toEqual([[statusRequest]]);
  });

  it('requires positive hardware presence before showing ONLINE or LOCKED for a paired wallet', () => {
    const update = vi.fn();
    watchPanelWallet(update);
    deliver({ type: 'KEEPKEY_STATE_CHANGED', state: 5 });
    expect(update).toHaveBeenCalledWith({ keepkeyState: 5, deviceLocked: false, devicePresent: false });
    for (const locked of [false, true]) {
      const model = deviceReadout(5, undefined, locked, false);
      expect(model).toMatchObject({ label: 'WATCH ONLY', ready: false, pulsing: false });
      expect(model.title).toContain('saved accounts');
    }
    expect(deviceReadout(5, undefined, false, true).label).toBe('ONLINE');
    expect(deviceReadout(5, undefined, true, true).label).toBe('LOCKED');
    expect(deviceReadout(4, undefined, false, false).label).toBe('OFFLINE');
  });

  it('delivers an address mismatch warning to the outer panel before any replacement arrives', () => {
    const update = vi.fn();
    watchPanelWallet(update);
    deliver({ type: 'WALLET_IDENTITY_CHANGED', mismatch: true });
    expect(update).toHaveBeenCalledWith(null, true);
    deliver({ type: 'KEEPKEY_STATE_CHANGED', state: 4 });
    expect(update).toHaveBeenLastCalledWith({ keepkeyState: 4, deviceLocked: false, devicePresent: false });
  });
});

describe('Clear Storage', () => {
  it('asks the worker once and relies on its restart', async () => {
    sendMessage.mockResolvedValue({ success: true });
    await expect(clearWalletStorage()).resolves.toBe(true);
    expect(sendMessage.mock.calls).toEqual([[{ type: 'CLEAR_WALLET_STORAGE' }]]);
  });

  it('never claims a completed reset for missing or unsuccessful replies', async () => {
    sendMessage
      .mockResolvedValueOnce({ success: false, error: 'Failed' })
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Channel closed'));
    for (let i = 0; i < 3; i++) await expect(clearWalletStorage()).resolves.toBe(false);
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });
});
