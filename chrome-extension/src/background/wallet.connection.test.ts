import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type * as VaultSdk from 'keepkey-vault-sdk';
vi.mock('./keepAlive', () => ({ withServiceWorkerKeepAlive: (operation: () => Promise<unknown>) => operation() }));

const stores = vi.hoisted(() => ({
  getApiKey: vi.fn(),
  saveApiKey: vi.fn(),
  loadPubkeys: vi.fn(),
  isCacheEnabled: vi.fn(),
  clearPubkeys: vi.fn(),
  savePubkeys: vi.fn(),
  create: vi.fn(),
  getClientId: vi.fn(),
  setClientId: vi.fn(),
}));
vi.mock('@extension/storage', () => ({
  keepKeyApiKeyStorage: { getApiKey: stores.getApiKey, saveApiKey: stores.saveApiKey },
  pubkeyStorage: {
    loadPubkeys: stores.loadPubkeys,
    isCacheEnabled: stores.isCacheEnabled,
    clearPubkeys: stores.clearPubkeys,
    savePubkeys: stores.savePubkeys,
  },
  vaultClientIdStorage: { get: stores.getClientId, set: stores.setClientId },
}));
vi.mock('keepkey-vault-sdk', () => ({ KeepKeySdk: { create: stores.create } }));
vi.mock('./chainConfig', () => ({
  getDefaultPaths: () => [
    { note: 'Ethereum account 0', addressNList: [1, 2, 3], networks: ['eip155:*'], type: 'address' },
  ],
}));

const key = 'synthetic-pairing-key';
const pubkey = {
  note: 'Ethereum account 0',
  address: '0x0000000000000000000000000000000000000001',
  networks: ['eip155:*'],
};
let client: { getApiKey: () => string; post: ReturnType<typeof vi.fn> };
let batchStatus = 423;
let fetcher: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  batchStatus = 423;
  stores.getApiKey.mockResolvedValue(key);
  stores.isCacheEnabled.mockResolvedValue(true);
  stores.loadPubkeys.mockResolvedValue({ pubkeys: [] });
  client = {
    getApiKey: () => key,
    post: vi.fn(async () => ({
      label: 'Synthetic KeepKey',
      device_id: 'wallet-a',
      pin_protection: true,
      pin_cached: false,
    })),
  };
  stores.create.mockResolvedValue({ getClient: () => client });
  fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/api/health')) return Response.json({ device_connected: true, device_locked: true });
    if (url.endsWith('/auth/pair')) return Response.json({ paired: true });
    if (url.endsWith('/api/pubkeys/batch'))
      return batchStatus === 423
        ? Response.json({ error: 'locked' }, { status: 423 })
        : Response.json({ pubkeys: [pubkey] });
    throw new Error('Unexpected synthetic request');
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe('locked Vault connection', () => {
  it('stays reachable and paired on a cold-start cache miss without requesting PIN', async () => {
    const wallet = await import('./wallet');
    const result = await wallet.init();
    expect(result.initialized).toBe(false);
    expect(wallet.getConnectionState()).toEqual({
      vaultReachable: true,
      paired: true,
      devicePresent: true,
      deviceLocked: true,
    });
    const batch = fetcher.mock.calls.find(([url]) => url.endsWith('/api/pubkeys/batch'));
    expect(batch?.[1]).toMatchObject({ headers: { 'X-KeepKey-Device-Access': 'cached' } });
    expect(stores.saveApiKey).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.some(([url]) => /sign|unlock/.test(url))).toBe(false);
  });

  it('keeps existing monitoring data while locked', async () => {
    stores.loadPubkeys.mockResolvedValue({ pubkeys: [pubkey], deviceInfo: { deviceId: 'wallet-a' } });
    const wallet = await import('./wallet');
    await wallet.init();
    expect(wallet.isInitialized()).toBe(true);
    expect(wallet.getPubkeys()[0].address).toBe(pubkey.address);
    expect(wallet.getConnectionState().deviceLocked).toBe(true);
    expect(stores.clearPubkeys).not.toHaveBeenCalled();
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it('uses foreground access only after an explicit wallet load', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    batchStatus = 200;
    await wallet.refreshPubkeys(true);
    const batches = fetcher.mock.calls.filter(([url]) => url.endsWith('/api/pubkeys/batch'));
    expect(batches).toHaveLength(2);
    expect(batches[0][1]).toMatchObject({ headers: { 'X-KeepKey-Device-Access': 'cached' } });
    expect(batches[1][1]).toMatchObject({ headers: { 'X-KeepKey-Device-Access': 'foreground' } });
    expect(wallet.isInitialized()).toBe(true);
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it('does not confuse a PIN-active feature-probe 423 with disconnection', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    vi.spyOn(client, 'post').mockRejectedValueOnce(Object.assign(new Error('PIN active'), { status: 423 }));
    await expect(wallet.probeDevice()).resolves.toBe(true);
    expect(wallet.getConnectionState()).toMatchObject({
      vaultReachable: true,
      paired: true,
      devicePresent: true,
      deviceLocked: true,
    });
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it('keeps pairing across a real API outage', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    wallet.markVaultUnreachable();
    expect(wallet.getConnectionState()).toEqual({
      vaultReachable: false,
      paired: true,
      devicePresent: false,
      deviceLocked: false,
    });
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it('does not let public health promote an unverified device identity after reconnect', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    wallet.markVaultUnreachable();
    wallet.recordVaultHealth({ device_connected: true, device_locked: true });
    expect(wallet.getConnectionState().devicePresent).toBe(true);
    expect(wallet.isDeviceConnected()).toBe(false);
  });

  it('discards the previous device cache before handling a new locked wallet', async () => {
    stores.loadPubkeys.mockResolvedValue({ pubkeys: [pubkey], deviceInfo: { deviceId: 'wallet-old' } });
    stores.clearPubkeys.mockImplementation(async () => stores.loadPubkeys.mockResolvedValue({ pubkeys: [] }));
    const wallet = await import('./wallet');
    await wallet.init();
    expect(stores.clearPubkeys).toHaveBeenCalledOnce();
    expect(wallet.getPubkeys()).toEqual([]);
    expect(wallet.isInitialized()).toBe(false);
    expect(wallet.getConnectionState()).toMatchObject({ vaultReachable: true, paired: true, deviceLocked: true });
  });
});

describe('wallet isolation', () => {
  const second = { ...pubkey, address: '0x0000000000000000000000000000000000000002' };
  const dynamic = { note: 'Solana account 0', address: 'test-only', networks: ['solana:synthetic'] };

  beforeEach(() => {
    stores.clearPubkeys.mockResolvedValue(true);
    stores.savePubkeys.mockResolvedValue(true);
    batchStatus = 200;
  });

  it('checks the active device even when the features probe is locked', async () => {
    const priorFetch = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async url =>
      url.endsWith('/api/v2/devices/active') ? Response.json({ device_id: 'wallet-b' }) : priorFetch(url),
    );
    stores.loadPubkeys.mockResolvedValue({ pubkeys: [pubkey], deviceInfo: { deviceId: 'wallet-a' } });
    client.post.mockRejectedValueOnce(Object.assign(new Error('Locked'), { status: 423 }));
    batchStatus = 423;
    const wallet = await import('./wallet');
    await wallet.init();
    expect(wallet.getDeviceId()).toBe('wallet-b');
    expect(wallet.getPubkeys()).toEqual([]);
    expect(wallet.isInitialized()).toBe(false);
  });

  it('never brings back stale stored keys when a purge fails and the device disappears', async () => {
    const wallet = await import('./wallet');
    stores.loadPubkeys.mockResolvedValue({ pubkeys: [pubkey], deviceInfo: { deviceId: 'wallet-a' } });
    await wallet.init();
    expect(wallet.isInitialized()).toBe(true);
    stores.clearPubkeys.mockResolvedValueOnce(false);
    await wallet.handleDeviceSwitch(null);
    vi.spyOn(client, 'post').mockRejectedValueOnce(new Error('device absent'));
    await wallet.init();
    expect(wallet.isInitialized()).toBe(false);
    expect(wallet.getPubkeys()).toEqual([]);
    expect(wallet.getDeviceId()).toBeNull();
  });

  it('discards the previous chain keys before a reconnect batch is saved', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    await wallet.addPubkey(dynamic);
    const invalidate = vi.fn(async () => {});
    wallet.onWalletInvalidated(invalidate);
    wallet.markVaultUnreachable();
    vi.spyOn(client, 'post').mockResolvedValueOnce({ device_id: 'wallet-b' });
    fetcher.mockImplementation(async url =>
      url.endsWith('/api/pubkeys/batch') ? Response.json({ pubkeys: [second] }) : Response.json({}, { status: 404 }),
    );
    await wallet.refreshFromDevice();
    expect(invalidate).toHaveBeenCalledOnce();
    expect(wallet.getPubkeys().map(p => p.address)).toEqual([second.address]);
    expect(stores.savePubkeys).toHaveBeenLastCalledWith(
      [expect.objectContaining({ address: second.address })],
      expect.objectContaining({ deviceId: 'wallet-b' }),
    );
  });

  it('invalidates dynamic keys when a passphrase changes the primary address on the same device', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    await wallet.addPubkey(dynamic);
    fetcher.mockResolvedValueOnce(Response.json({ pubkeys: [second] }));
    await wallet.refreshPubkeys();
    expect(wallet.getPubkeys().map(p => p.address)).toEqual([second.address]);
    expect(stores.clearPubkeys).toHaveBeenCalledOnce();
  });

  it.each([200, 409])('never restores old cache after an empty or changed batch (%s)', async status => {
    const wallet = await import('./wallet');
    await wallet.init();
    await wallet.addPubkey(dynamic);
    stores.loadPubkeys.mockResolvedValue({ pubkeys: [pubkey], deviceInfo: { deviceId: 'wallet-a' } });
    fetcher.mockResolvedValueOnce(Response.json({ pubkeys: [] }, { status }));
    await wallet.refreshPubkeys();
    expect(wallet.getPubkeys()).toEqual([]);
    expect(wallet.isInitialized()).toBe(false);
    expect(stores.clearPubkeys).toHaveBeenCalledOnce();
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it('compares only the cached primary account, without unlocking or changing the view during a poll', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    await wallet.addPubkey(dynamic);
    wallet.recordVaultHealth({ device_connected: true, device_locked: false });
    fetcher.mockClear();
    fetcher
      .mockResolvedValueOnce(Response.json({ pubkeys: [{ ...pubkey, address: pubkey.address.toUpperCase() }] }))
      .mockResolvedValueOnce(Response.json({ pubkeys: [second] }))
      .mockResolvedValueOnce(Response.json({}, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ code: 'DEVICE_ACCESS_REQUIRED' }, { status: 423 }))
      .mockResolvedValueOnce(Response.json({ error: 'locked' }, { status: 423 }))
      .mockRejectedValueOnce(new Error('offline'));
    for (const expected of [false, true, true, true, false, false]) {
      await expect(wallet.cachedWalletChanged()).resolves.toBe(expected);
    }
    wallet.recordVaultHealth({ device_connected: true, device_locked: true });
    await expect(wallet.cachedWalletChanged()).resolves.toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(6);
    for (const [url, options] of fetcher.mock.calls) {
      expect(url).toMatch(/\/api\/pubkeys\/batch$/);
      expect(options.headers['X-KeepKey-Device-Access']).toBe('cached');
      expect(JSON.parse(options.body).paths).toEqual([
        { note: pubkey.note, address_n: [1, 2, 3], networks: pubkey.networks, type: 'address' },
      ]);
    }
    expect(stores.clearPubkeys).not.toHaveBeenCalled();
    expect(wallet.getPubkeys()).toContainEqual(dynamic);
  });

  it('compares Bitcoin-only wallet xpubs case-sensitively on the original script path', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    const networks = ['bip122:000000000019d6689c085ae165831e93'];
    const bitcoin = { networks, note: 'Bitcoin account 0', pubkey: 'xpubSynthetic' };
    wallet.addPath({ ...wallet.getPaths()[0], networks, note: bitcoin.note, type: 'xpub', script_type: 'p2pkh' });
    wallet.recordVaultHealth({ device_connected: true, device_locked: false });
    fetcher
      .mockResolvedValueOnce(Response.json({ pubkeys: [bitcoin] }))
      .mockResolvedValueOnce(Response.json({ pubkeys: [bitcoin] }))
      .mockResolvedValueOnce(Response.json({ pubkeys: [{ ...bitcoin, pubkey: 'xpubsynthetic' }] }));
    await wallet.refreshPubkeys();
    await expect(wallet.cachedWalletChanged()).resolves.toBe(false);
    await expect(wallet.cachedWalletChanged()).resolves.toBe(true);
    expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body).paths).toMatchObject([
      { note: bitcoin.note, script_type: 'p2pkh', type: 'xpub' },
    ]);
  });

  it('ignores an old passive check completing after another switch', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    wallet.recordVaultHealth({ device_connected: true, device_locked: false });
    fetcher.mockResolvedValueOnce(Response.json({ pubkeys: [second] }));
    const pending = wallet.cachedWalletChanged();
    await wallet.handleDeviceSwitch(null);
    await expect(pending).resolves.toBe(false);
  });

  it('releases the old wallet and publishes new keys only after the active ID and readiness are rechecked', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    await wallet.addPubkey(dynamic);
    wallet.addPath({ ...wallet.getPaths()[0], note: 'Added account', accountIndex: 3 });
    const invalidate = vi.fn(async () => {});
    wallet.onWalletInvalidated(invalidate);
    fetcher.mockClear();
    stores.loadPubkeys.mockClear();
    stores.savePubkeys.mockClear();
    fetcher.mockImplementation(async url => {
      expect(wallet.getPubkeys()).toEqual([]);
      expect(wallet.isInitialized()).toBe(false);
      expect(stores.savePubkeys).not.toHaveBeenCalled();
      expect(invalidate).toHaveBeenCalledOnce();
      return url.endsWith('/api/v2/devices/active')
        ? Response.json({ device_id: 'wallet-b', state: 'ready' })
        : Response.json({ pubkeys: [second] });
    });
    await wallet.reloadActiveWallet();
    expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/v2/devices/active',
      '/api/pubkeys/batch',
      '/api/v2/devices/active',
    ]);
    const options = fetcher.mock.calls[1][1];
    expect(options.headers['X-KeepKey-Device-Access']).toBe('foreground');
    expect(JSON.parse(options.body).paths.map((path: { note: string }) => path.note)).toEqual([
      pubkey.note,
      'Added account',
    ]);
    expect(wallet.getDeviceId()).toBe('wallet-b');
    expect(wallet.getPubkeys()).toEqual([second]);
    expect(wallet.isInitialized()).toBe(true);
    expect(wallet.getConnectionState()).toMatchObject({ deviceLocked: false, paired: true });
    expect(stores.savePubkeys).toHaveBeenCalledWith([second], expect.objectContaining({ deviceId: 'wallet-b' }));
    expect(stores.loadPubkeys).not.toHaveBeenCalled();
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it.each(['needs_pin', 'needs_passphrase', 'needs_init', 'disconnected', undefined])(
    'requires a ready active wallet before requesting any foreground keys (%s)',
    async status => {
      const wallet = await import('./wallet');
      await wallet.init();
      fetcher.mockClear();
      fetcher.mockResolvedValueOnce(
        status === 'disconnected'
          ? Response.json({}, { status: 404 })
          : Response.json({ device_id: 'wallet-b', state: status }),
      );
      await expect(wallet.reloadActiveWallet()).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(wallet.isInitialized()).toBe(false);
      expect(wallet.getPubkeys()).toEqual([]);
      expect(wallet.getConnectionState().paired).toBe(true);
    },
  );

  it.each(['switch', 'lock', 'empty', 'offline', 'session conflict', 'reset'])(
    'keeps the wallet released if a foreground load fails (%s)',
    async reason => {
      const wallet = await import('./wallet');
      await wallet.init();
      stores.loadPubkeys.mockResolvedValue({ pubkeys: [pubkey], deviceInfo: { deviceId: 'wallet-a' } });
      stores.savePubkeys.mockClear();
      fetcher
        .mockResolvedValueOnce(Response.json({ device_id: 'wallet-b', state: 'ready' }))
        .mockImplementationOnce(async () => {
          if (reason === 'reset') await wallet.beginStorageReset();
          if (reason === 'offline') throw new Error('offline');
          if (reason === 'session conflict') return Response.json({}, { status: 409 });
          return Response.json({ pubkeys: reason === 'empty' ? [] : [second] });
        })
        .mockResolvedValueOnce(
          Response.json({
            device_id: reason === 'switch' ? 'wallet-c' : 'wallet-b',
            state: reason === 'lock' ? 'needs_passphrase' : 'ready',
          }),
        );
      await expect(wallet.reloadActiveWallet()).rejects.toThrow();
      expect(wallet.isInitialized()).toBe(false);
      expect(wallet.getPubkeys()).toEqual([]);
      expect(stores.savePubkeys).not.toHaveBeenCalled();
      expect(stores.saveApiKey).not.toHaveBeenCalled();
    },
  );

  it('ignores a late batch reply after a reset', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    let finish!: () => void;
    const batch = new Promise<Response>(resolve => {
      finish = () => resolve(Response.json({ pubkeys: [pubkey] }));
    });
    fetcher.mockReturnValueOnce(batch);
    const pending = wallet.refreshPubkeys();
    await vi.waitFor(() =>
      expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/api/pubkeys/batch'))).toHaveLength(2),
    );
    await wallet.beginStorageReset();
    finish();
    await pending;
    expect(wallet.getPubkeys()).toEqual([]);
    expect(stores.savePubkeys).toHaveBeenCalledOnce();
    expect(wallet.isInitialized()).toBe(false);
  });

  it('finishes already started writes before clearing the persisted wallet', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    let finish!: () => void;
    stores.savePubkeys.mockReturnValueOnce(
      new Promise(resolve => {
        finish = () => resolve(true);
      }),
    );
    const write = wallet.addPubkey(dynamic);
    await vi.waitFor(() => expect(stores.savePubkeys).toHaveBeenCalledTimes(2));
    const purge = wallet.handleDeviceSwitch(null);
    expect(wallet.getPubkeys()).toEqual([]);
    expect(stores.clearPubkeys).not.toHaveBeenCalled();
    finish();
    await Promise.all([purge, write]);
    expect(stores.clearPubkeys).toHaveBeenCalledOnce();
  });
});

describe('re-pair after Desktop rejects the saved key', () => {
  const repairedKey = 'synthetic-repaired-key';
  let storedClientId: string;
  let pairBodies: any[];

  beforeEach(() => {
    storedClientId = '';
    pairBodies = [];
    stores.getClientId.mockImplementation(async () => storedClientId);
    stores.setClientId.mockImplementation(async (id: string) => {
      storedClientId = id;
    });
    // The SDK reports whatever key it was created with, like the real VaultClient.
    stores.create.mockImplementation(async (cfg: { apiKey?: string }) => ({
      getClient: () => ({ ...client, getApiKey: () => cfg.apiKey }),
    }));
    const base = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url.endsWith('/auth/pair') && opts?.method === 'POST') {
        pairBodies.push(JSON.parse(String(opts.body)));
        return Response.json({ apiKey: repairedKey, reused: true });
      }
      if (url.endsWith('/auth/pair')) return Response.json({ paired: false }, { status: 401 });
      return base(url, opts);
    });
  });

  it('pairs with a stable clientId generated once and stored', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    expect(pairBodies).toHaveLength(1);
    expect(pairBodies[0]).toMatchObject({ name: 'KeepKey Browser Extension' });
    expect(typeof pairBodies[0].clientId).toBe('string');
    expect(pairBodies[0].clientId.length).toBeGreaterThanOrEqual(16);
    expect(storedClientId).toBe(pairBodies[0].clientId);
    expect(stores.setClientId).toHaveBeenCalledOnce();

    // A later re-pair (fresh service worker) sends the same id, so Desktop reuses its pairing.
    vi.resetModules();
    const again = await import('./wallet');
    await again.init();
    expect(pairBodies).toHaveLength(2);
    expect(pairBodies[1].clientId).toBe(pairBodies[0].clientId);
    expect(stores.setClientId).toHaveBeenCalledOnce();
  });

  it('hands the paired key to the SDK so it never pairs without the clientId', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    expect(stores.create).toHaveBeenCalledWith(expect.objectContaining({ apiKey: repairedKey }));
    expect(stores.saveApiKey).toHaveBeenLastCalledWith(repairedKey);
  });

  it('reuses an existing clientId without generating a new one', async () => {
    storedClientId = 'existing-install-client-id';
    const wallet = await import('./wallet');
    await wallet.init();
    expect(pairBodies[0].clientId).toBe('existing-install-client-id');
    expect(stores.setClientId).not.toHaveBeenCalled();
  });
});

describe('SDK re-pair on a 403 from a sign route', () => {
  const repairedKey = 'synthetic-repaired-key';
  const clientId = 'existing-install-client-id';
  let validKey: string;
  let rejectSign: boolean;
  let pairBodies: any[];

  beforeEach(async () => {
    validKey = key;
    rejectSign = false;
    pairBodies = [];
    stores.getClientId.mockResolvedValue(clientId);
    // The real SDK client, so its own 403 handling runs.
    const { KeepKeySdk } = await vi.importActual<typeof VaultSdk>('keepkey-vault-sdk');
    stores.create.mockImplementation((cfg: any) => KeepKeySdk.create(cfg));
    fetcher.mockImplementation(async (url: string, opts?: RequestInit) => {
      const bearer = String((opts?.headers as Record<string, string> | undefined)?.Authorization ?? '');
      const authed = bearer === `Bearer ${validKey}`;
      if (url.endsWith('/api/health')) return Response.json({ device_connected: true, device_locked: false });
      if (url.endsWith('/auth/pair') && opts?.method === 'POST') {
        pairBodies.push(JSON.parse(String(opts.body)));
        validKey = repairedKey;
        return Response.json({ apiKey: repairedKey, reused: true });
      }
      if (url.endsWith('/auth/pair'))
        return authed ? Response.json({ paired: true }) : Response.json({ paired: false }, { status: 401 });
      if (url.endsWith('/system/info/get-features'))
        return Response.json({ label: 'Synthetic KeepKey', device_id: 'wallet-a' });
      if (url.endsWith('/api/pubkeys/batch')) return Response.json({ pubkeys: [pubkey] });
      if (url.endsWith('/eth/sign-transaction')) {
        if (!authed) return Response.json({ error: 'Invalid API key' }, { status: 403 });
        if (rejectSign) return Response.json({ error: 'User cancelled signing on device' }, { status: 403 });
        return Response.json({ signed: true });
      }
      throw new Error('Unexpected synthetic request');
    });
  });

  it('surfaces a refused signature without a pairing prompt or a new key', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    rejectSign = true;
    await expect(wallet.signViaVault('/eth/sign-transaction', {})).rejects.toMatchObject({ status: 403 });
    expect(pairBodies).toHaveLength(0);
    expect(wallet.getSdk().getClient().getApiKey()).toBe(key);
    expect(stores.saveApiKey).not.toHaveBeenCalled();
  });

  it('re-pairs once with the clientId and saves the key when Desktop revoked it', async () => {
    const wallet = await import('./wallet');
    await wallet.init();
    validKey = 'revoked-in-desktop';
    const results = await Promise.all([
      wallet.signViaVault('/eth/sign-transaction', {}),
      wallet.signViaVault('/eth/sign-transaction', {}),
    ]);
    expect(results).toEqual([{ signed: true }, { signed: true }]);
    expect(pairBodies).toHaveLength(1);
    expect(pairBodies[0]).toMatchObject({ name: 'KeepKey Browser Extension', clientId });
    expect(wallet.getSdk().getClient().getApiKey()).toBe(repairedKey);
    expect(stores.saveApiKey).toHaveBeenLastCalledWith(repairedKey);
  });
});
