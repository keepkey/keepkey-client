import {
  accountsByNetworkStorage,
  approvalStorage,
  assetContextStorage,
  blockchainDataStorage,
  blockchainStorage,
  chainIdStorage,
  completedStorage,
  customEvmNetworksStorage,
  customTokensStorageApi,
  dappStorage,
  ethAccountsStorage,
  keepKeyApiKeyStorage,
  pubkeyStorage,
  requestStorage,
  web3ProviderStorage,
} from '@extension/storage';
import { HIVE_SITES_KEY } from './chains/hiveSitePermissions';

async function clearHivePubkeys() {
  // Includes both legacy per-device entries and current per-wallet entries.
  // Never read every storage value to discover names on older browsers.
  const names = await chrome.storage.local.getKeys();
  const keys = names.filter(name => name.startsWith('hivePubkey:'));
  if (keys.length) await chrome.storage.local.remove(keys);
}

/** Explicit Settings reset only. The worker invalidates active sessions first.
 * Keep the installation's pairing client ID, gateway registration and preferences. */
export async function clearWalletStorage(): Promise<void> {
  const resets = [
    () => keepKeyApiKeyStorage.saveApiKey(''),
    () => pubkeyStorage.clearPubkeys(),
    () => requestStorage.clearEvents(),
    () => approvalStorage.clearEvents(),
    () => completedStorage.clearEvents(),
    () => assetContextStorage.clearContext(),
    () => blockchainStorage.set([]),
    () => blockchainDataStorage.set({}),
    () => dappStorage.set([]),
    () => web3ProviderStorage.clearWeb3Provider(),
    () => chainIdStorage.setChainId('1'),
    () => customEvmNetworksStorage.set([]),
    () => customTokensStorageApi.clearAll(),
    () => ethAccountsStorage.set([0]),
    () => accountsByNetworkStorage.set({}),
    () =>
      chrome.storage.local.remove([
        HIVE_SITES_KEY,
        'keepkey-evm-address',
        'keepkey-portfolio-cache',
        'keepkey_vault_pubkeys',
        'keepkey_vault_device_info',
      ]),
    clearHivePubkeys,
  ];

  // A storage adapter can throw synchronously or report failure as false.
  // Finish all independent work before replying, without surfacing key names or values.
  const results = await Promise.allSettled(resets.map(async reset => reset()));
  if (results.some(result => result.status === 'rejected' || result.value === false)) {
    throw new Error('Some wallet data could not be cleared. Please try Clear Storage again.');
  }
}
