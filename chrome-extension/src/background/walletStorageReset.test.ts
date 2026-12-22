import { afterEach, describe, expect, it, vi } from 'vitest';

// Exercise the real storage wrappers against a disposable in-memory extension area.
vi.mock('@extension/storage', () => import('../../../packages/storage/lib/index'));

const defaults: Record<string, unknown> = {
  'keepkey-api-key': '',
  keepkey_client_pubkeys: null,
  keepkey_client_device_info: null,
  keepkey_client_last_paired: null,
  'keepkey-requests': [],
  'keepkey-approvals': [],
  'keepkey-completed': [],
  'keepkey-asset-context': {},
  blockchains: [],
  blockchainData: {},
  dapps: [],
  'web3-provider': null,
  'chainId-storage-key': '1',
  'keepkey-custom-evm-networks': [],
  'custom-tokens-storage-key': {},
  'keepkey-eth-accounts': [0],
  'keepkey-accounts-by-network': {},
};
const removed = [
  'hiveConnectedOrigins',
  'hivePubkey:device',
  'hivePubkey:device:account',
  'keepkey-evm-address',
  'keepkey-portfolio-cache',
  'keepkey_vault_pubkeys',
  'keepkey_vault_device_info',
];
const preserved = {
  'keepkey-vault-client-id': 'installation',
  'keepkey-agent-mode': true,
  'keepkey-agent-control': false,
  'keepkey-pioneer-query-key': 'gateway',
  'keepkey-pioneer-query-key-registered': 'registered',
  keepkey_client_cache_enabled: false,
  'masking-settings': { enableMetaMaskMasking: true },
  'keepkey-testnet-settings': { showTestnets: true },
  'keepkey-token-visibility': { example: 'hidden' },
  hivePubkeyPreferences: 'unrelated',
  other: 'untouched',
};

async function setup() {
  const values: Record<string, unknown> = {
    ...Object.fromEntries([...Object.keys(defaults), ...removed].map(k => [k, 'old'])),
    ...preserved,
  };
  const local = {
    get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.map(k => [k, values[k]]))),
    getKeys: vi.fn(async () => Object.keys(values)),
    remove: vi.fn(async (keys: string[]) => {
      for (const key of keys) delete values[key];
    }),
    set: vi.fn(async (changes: object) => {
      Object.assign(values, changes);
    }),
    onChanged: { addListener: vi.fn() },
  };
  vi.stubGlobal('chrome', { storage: { local } });
  const { clearWalletStorage } = await import('./walletStorageReset');
  return { clearWalletStorage, local, values };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('explicit Clear Storage', () => {
  it('clears device, portfolio, account, request, token and migration data while preserving settings', async () => {
    const { clearWalletStorage, values, local } = await setup();
    await clearWalletStorage();
    expect(values).toEqual({ ...defaults, ...preserved });
    await clearWalletStorage();
    expect(values).toEqual({ ...defaults, ...preserved });
    expect(local.get.mock.calls.every(([keys]) => Array.isArray(keys) && keys.length === 1)).toBe(true);
  });

  it('treats a false pubkey clear as a failure and still clears independent data', async () => {
    const { clearWalletStorage, values } = await setup();
    const { pubkeyStorage } = await import('@extension/storage');
    vi.spyOn(pubkeyStorage, 'clearPubkeys').mockResolvedValueOnce(false);
    await expect(clearWalletStorage()).rejects.toThrow('Some wallet data could not be cleared');
    expect(values.keepkey_client_pubkeys).toBe('old');
    expect(values['keepkey-portfolio-cache']).toBeUndefined();
    expect(values['keepkey-api-key']).toBe('');
    expect(values['keepkey-accounts-by-network']).toEqual({});
  });

  it('reports a partial failure after both synchronous and asynchronous errors without exposing details', async () => {
    const { clearWalletStorage, local, values } = await setup();
    const { requestStorage } = await import('@extension/storage');
    vi.spyOn(requestStorage, 'clearEvents').mockImplementationOnce(() => {
      throw new Error('private storage detail');
    });
    local.getKeys.mockRejectedValueOnce(new Error('private key name'));
    await expect(clearWalletStorage()).rejects.toThrow(
      /^Some wallet data could not be cleared\. Please try Clear Storage again\.$/,
    );
    expect(values['keepkey-requests']).toBe('old');
    expect(values['hivePubkey:device']).toBe('old');
    expect(values['keepkey-approvals']).toEqual([]);
    expect(values.keepkey_client_pubkeys).toBeNull();
    expect(values['keepkey-portfolio-cache']).toBeUndefined();
  });
});
