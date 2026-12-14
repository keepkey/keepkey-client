import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { KeepKeySdk } from 'keepkey-vault-sdk';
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
