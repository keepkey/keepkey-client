import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveSolanaAccount, prefetchSolanaAccounts, prefetchSolanaPubkey, resetSolanaState } from './solanaHandler';
import { getTonAddress, prefetchTonAddress, resetTonState } from './tonHandler';
import { handleTronRequest, prefetchTronPubkey, resetTronState } from './tronHandler';
import { getHiveAccountInfo, resetHiveState } from './hiveHandler';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  addPubkey: vi.fn(),
  isDeviceConnected: vi.fn(),
  probeDevice: vi.fn(),
  getAccounts: vi.fn(),
  storageGet: vi.fn(),
  storageSet: vi.fn(),
}));
vi.mock('@extension/storage', () => ({ accountsByNetworkStorage: { getAccounts: mocks.getAccounts } }));
vi.mock('../wallet', () => ({
  getDeviceId: () => 'device',
  getAddressForNetwork: (network: string) => (network === 'eip155:1' ? 'account' : undefined),
  getPubkeys: () => [],
  getSdk: () => ({}),
  addPubkey: mocks.addPubkey,
  isDeviceConnected: mocks.isDeviceConnected,
  probeDevice: mocks.probeDevice,
}));
vi.mock('../vaultDeviceAccess', () => ({ readFromVault: mocks.read, shouldRetryWithForeground: () => false }));
vi.mock('../pioneerKey', () => ({ pioneerFetch: async () => Response.json([0]) }));

beforeEach(() => {
  resetHiveState();
  resetTonState();
  resetTronState();
  resetSolanaState();
  vi.resetAllMocks();
  mocks.isDeviceConnected.mockReturnValue(true);
  vi.stubGlobal('chrome', {
    storage: { local: { get: mocks.storageGet, set: mocks.storageSet, remove: vi.fn() } },
  });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  {
    chain: 'Solana',
    address: () => deriveSolanaAccount(0),
    prefetch: prefetchSolanaPubkey,
    reset: resetSolanaState,
  },
  {
    chain: 'TON',
    address: () => getTonAddress(true),
    prefetch: prefetchTonAddress,
    reset: resetTonState,
  },
  {
    chain: 'Tron',
    address: () => handleTronRequest('tron_connect', [], {}, '', null, vi.fn()),
    prefetch: prefetchTronPubkey,
    reset: resetTronState,
  },
])('$chain wallet session', ({ address, prefetch, reset }) => {
  // Both placeholders satisfy the TON format check.
  const old = 'UQ' + 'a'.repeat(46);
  const current = 'UQ' + 'b'.repeat(46);

  it('discards a previous device reply even if the new wallet is already cached', async () => {
    let finish!: () => void;
    mocks.read
      .mockReturnValueOnce(new Promise(resolve => (finish = () => resolve({ address: old }))))
      .mockResolvedValueOnce({ address: current });
    const stale = address();
    reset();
    expect(await address()).toBe(current);
    finish();
    await expect(stale).rejects.toMatchObject({ code: 4100 });
    expect(await address()).toBe(current);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.addPubkey).toHaveBeenCalledTimes(1);
    expect(mocks.addPubkey).toHaveBeenCalledWith(expect.objectContaining({ address: current }));
  });

  it('stops a background probe that crossed a reset', async () => {
    mocks.isDeviceConnected.mockReturnValue(false);
    mocks.probeDevice.mockResolvedValue(true);
    const pending = prefetch();
    reset();
    await pending;
    expect(mocks.probeDevice).toHaveBeenCalledOnce();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.addPubkey).not.toHaveBeenCalled();
  });

  it('withholds the old address if the wallet changes during persistence', async () => {
    mocks.read.mockResolvedValue({ address: old });
    mocks.addPubkey.mockImplementationOnce(reset);
    await expect(address()).rejects.toMatchObject({ code: 4100 });
  });
});

it('stops the entire Solana prefetch loop after a device change', async () => {
  mocks.getAccounts.mockResolvedValue([0, 1, 2]);
  mocks.read.mockImplementationOnce(async () => {
    resetSolanaState();
    return { address: 'old' };
  });
  await prefetchSolanaAccounts();
  expect(mocks.read).toHaveBeenCalledOnce();
  expect(mocks.addPubkey).not.toHaveBeenCalled();
});

it('drops an old Hive storage read across a reset even with the same wallet identity', async () => {
  mocks.storageGet
    .mockResolvedValueOnce({ 'hivePubkey:device:account': 'STMold' })
    .mockResolvedValueOnce({ 'hivePubkey:device:account': 'STMcurrent' });
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: true, account: { name: 'current' } }));
  const stale = getHiveAccountInfo();
  resetHiveState();
  const current = getHiveAccountInfo();
  await expect(stale).resolves.toEqual({ ok: false, reason: 'wallet-changed' });
  await expect(current).resolves.toMatchObject({ ok: true, pubkey: 'STMcurrent' });
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/STMcurrent$/), expect.anything());
});

it('never persists a Hive address obtained before reset', async () => {
  mocks.read.mockImplementationOnce(async () => {
    resetHiveState();
    return { address: 'STMold' };
  });
  await expect(getHiveAccountInfo()).resolves.toEqual({ ok: false, reason: 'wallet-changed' });
  expect(mocks.storageSet).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
