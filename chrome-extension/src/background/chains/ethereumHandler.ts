/*
    Ethereum Provider Refactored
*/

import type { JsonRpcProvider } from 'ethers';
import { Contract, parseEther, Transaction } from 'ethers';
import type { ProviderRpcError } from '../utils';
import { reportActivityToVault } from '../activityReport';
import { createProviderRpcError } from '../utils';
import { signatureComplete } from '../signatureComplete';
import {
  requestStorage,
  web3ProviderStorage,
  assetContextStorage,
  blockchainDataStorage,
  blockchainStorage,
} from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import { ChainToNetworkId, caipToNetworkId, networkIdToIcon } from '../chainConfig';
import * as wallet from '../wallet';
import { signEthereumMessage } from '../evmIdentity';
import { buildFeeWarning, getFeeFloor, getPriorityFeeFloor, type FeeChoice, type FeeWarning } from './feeFloors';
import { openSidePanel, setApprovalBadge } from '../popup';
import { getChainInfo, makeStaticProvider } from './registry';
import { isTransientRpcError, withRpcFailoverByNetworkId } from './rpcFailover';
import { getLastResortRpcs } from './lastResortRpcs';
import {
  extractTypedData,
  permitTokenAddresses,
  summarizeTypedData,
  toTokenMeta,
  withTokenMetadata,
  type TokenMeta,
  type TypedDataSummary,
} from './evmTypedData';
import { assertDappChainMatchesProvider, assertProviderMatchesCaip } from './providerGuard';
import { assertMatchingClearSignReport, getClearSignReport, type ClearSignReport } from '../clearSignReport';
import { checkSiwe, eip191Text, type SiweCheck } from './siwe';
import { methodNotAvailableMessage, walletGetCapabilities } from './eip5792';
import { isRevertError, revertCardMessage, revertMessage, revertReason } from '@extension/shared';

const TAG = ' | ethereumHandler | ';
const DOMAIN_WHITE_LIST = [];

const HARDENED = 0x80000000;

/**
 * Derive the addressNList for the currently selected ETH account.
 * Looks up the pubkey matching ADDRESS to find its account index.
 * Uses explicit accountIndex field (set during path enrichment), with note regex as fallback.
 * Falls back to account 0 path if not found.
 */
const getAddressNListForAddress = (address: string): number[] => {
  const DEFAULT_PATH = [HARDENED + 44, HARDENED + 60, HARDENED + 0, 0, 0];
  if (!address) return DEFAULT_PATH;

  const allPubkeys = wallet.getPubkeys();
  const normalizedAddr = address.toLowerCase();
  const match = allPubkeys.find(
    (pk: any) =>
      (pk.networks?.includes('eip155:1') || pk.networks?.includes('eip155:*')) &&
      (pk.address?.toLowerCase() === normalizedAddr || pk.master?.toLowerCase() === normalizedAddr),
  );

  if (!match) return DEFAULT_PATH;

  // Prefer explicit accountIndex (set during pubkey enrichment in wallet.ts)
  let accountIndex: number;
  if (match.accountIndex !== undefined) {
    accountIndex = match.accountIndex;
  } else {
    // Fallback: parse from note field
    const accountMatch = match.note?.match(/account\s*(\d+)/i);
    accountIndex = accountMatch ? parseInt(accountMatch[1], 10) : 0;
  }

  if (accountIndex === 0) {
    return [HARDENED + 44, HARDENED + 60, HARDENED + 0, 0, 0];
  }
  return [HARDENED + 44, HARDENED + 60, HARDENED + accountIndex, 0, 0];
};

interface ChainInfo {
  chainId: string;
  name: string;
  logo: string;
  rgb: string;
  rpc: string;
  namespace: string;
  caip: string;
}

interface Eip155Chains {
  [key: string]: ChainInfo;
}

type Event = {
  id: string;
  type: string;
  request: any;
  status: 'request' | 'approval' | 'completed';
  timestamp: string;
};

const convertHexToDecimalChainId = (hexChainId: string): number => {
  return parseInt(hexChainId, 16);
};

const sanitizeChainId = (chainId: string): string => {
  return chainId.replace(/^0x0x/, '0x');
};

// Track failed RPCs to avoid retrying them immediately
const failedRpcs = new Map<string, number>(); // URL -> timestamp of failure
const RPC_RETRY_DELAY = 60000; // Don't retry failed RPC for 1 minute

// Stored RPC list for the active provider. Legacy shim: pre-0.0.31
// Pioneer seeds wrote the fallback list under `fallbacks` — a key no
// failover loop reads — so existing installs degenerated to a single
// URL. Merge it in so they get the full list without waiting for a
// reseed.
const storedRpcList = (currentProvider: any): string[] =>
  currentProvider.providers && currentProvider.providers.length > 0
    ? currentProvider.providers
    : [
        currentProvider.providerUrl,
        ...(Array.isArray(currentProvider.fallbacks) ? currentProvider.fallbacks : []),
      ].filter(Boolean);

// Helper function to get the provider with RPC failover
const getProvider = async (): Promise<JsonRpcProvider> => {
  const tag = TAG + ' | getProvider | ';

  // Clean up expired RPC failure entries
  const now = Date.now();
  for (const [url, failedAt] of failedRpcs) {
    if (now - failedAt >= RPC_RETRY_DELAY) {
      failedRpcs.delete(url);
    }
  }

  const currentProvider = await web3ProviderStorage.getWeb3Provider();
  console.log(tag, 'currentProvider from storage:', currentProvider);

  if (!currentProvider) {
    throw createProviderRpcError(4900, 'Provider not properly configured');
  }

  // Get all available RPC URLs
  const rpcUrls = storedRpcList(currentProvider);
  if (!rpcUrls || rpcUrls.length === 0 || !rpcUrls[0]) {
    throw createProviderRpcError(4900, 'No RPC URLs available');
  }

  console.log(tag, 'Available RPCs:', rpcUrls.length);

  // Filter out recently failed RPCs
  const availableRpcs = rpcUrls.filter(url => {
    const failedAt = failedRpcs.get(url);
    if (failedAt && now - failedAt < RPC_RETRY_DELAY) {
      console.log(tag, 'Skipping recently failed RPC:', url);
      return false;
    }
    return true;
  });

  if (availableRpcs.length === 0) {
    console.warn(tag, 'All RPCs recently failed, retrying anyway...');
    failedRpcs.clear(); // Reset failures and try again
    availableRpcs.push(...rpcUrls);
  }

  // Try each RPC until one works
  const errors = [];
  for (const rpcUrl of availableRpcs) {
    try {
      const cleanUrl = rpcUrl.trim();
      console.log(tag, `Trying RPC [${availableRpcs.indexOf(rpcUrl) + 1}/${availableRpcs.length}]:`, cleanUrl);

      // 5s transport-level timeout (FetchRequest) is the real fix —
      // without it the awaited promise can race-out at the application
      // layer while ethers' internal retry loop keeps the abandoned
      // request alive (and re-tries on backoff). With timeoutMs the
      // transport itself aborts at 5s, so the outer Promise.race is
      // redundant.
      const provider = makeStaticProvider(
        cleanUrl,
        currentProvider.networkId || currentProvider.chainId || 'eip155:1',
        {
          timeoutMs: 5000,
        },
      );
      const blockNumber = await provider.getBlockNumber();

      console.log(tag, '✅ RPC working! Block:', blockNumber, 'URL:', cleanUrl);

      // Update the primary URL to the working one
      if (currentProvider.providerUrl !== cleanUrl) {
        currentProvider.providerUrl = cleanUrl;
        await web3ProviderStorage.saveWeb3Provider(currentProvider);
        console.log(tag, 'Updated primary RPC to:', cleanUrl);
      }

      return provider;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(tag, '❌ RPC failed:', rpcUrl, message);
      errors.push({ url: rpcUrl, error: message });
      failedRpcs.set(rpcUrl, now);
    }
  }

  // All RPCs failed
  console.error(tag, 'All RPCs failed:', errors);
  throw createProviderRpcError(
    4900,
    `All ${availableRpcs.length} RPC endpoints failed. Errors: ${errors.map(e => `${e.url}: ${e.error}`).join('; ')}`,
  );
};

// Handler functions for each method

/**
 * Normalize a stored chainId to a number. The codebase has TWO conventions
 * in the wild:
 *   - decimal string (legacy switch path: "56")
 *   - hex string (custom-add + Pioneer-discovered path: "0x38")
 * Be robust to both. Returns null when unparseable.
 */
const parseChainId = (raw: unknown): number | null => {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw).trim();
  const n = /^0x/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);
  return Number.isFinite(n) ? n : null;
};

const handleEthChainId = async () => {
  const currentProvider = await web3ProviderStorage.getWeb3Provider();
  const n = parseChainId(currentProvider?.chainId);
  if (n == null) {
    console.warn(TAG, 'eth_chainId: unparseable stored chainId, defaulting to 0x1:', currentProvider?.chainId);
    return '0x1';
  }
  const chainIdHex = '0x' + n.toString(16);
  console.log(TAG, 'eth_chainId returning:', chainIdHex, '(stored:', currentProvider?.chainId, ')');
  return chainIdHex;
};

const handleNetVersion = async () => {
  const currentProvider = await web3ProviderStorage.getWeb3Provider();
  const n = parseChainId(currentProvider?.chainId);
  // net_version is the decimal chainId as a string. Falling back to "1"
  // matches the eth_chainId default above.
  return (n ?? 1).toString();
};

// All read handlers below run through `withRpcFailover` (defined later
// in this file) so a narrow-purpose URL like Flashbots — whose
// `getBlockNumber` succeeds but whose `eth_call` / `eth_getBalance` /
// `eth_getCode` / etc. return HTTP 403 with JSON-RPC -32601 "rpc method
// is not whitelisted" — gets demoted on the actual call instead of
// being repeatedly preferred by `getProvider`'s pre-flight test.
//
// Method-rejection errors are classified as transient by
// `isTransientRpcError`, so each failure cools the URL for 60s in
// `failedRpcs` and the next call goes elsewhere.

const handleEthGetBlockByNumber = async (params: any) => {
  // Passthrough raw RPC. ethers v6 `provider.getBlock(...)` returns a
  // `Block` class instance whose field set is a SUBSET of the JSON-RPC
  // spec response (drops sha3Uncles, logsBloom, transactionsRoot,
  // stateRoot, receiptsRoot, difficulty, totalDifficulty, size, uncles)
  // and whose prototype/methods are stripped when we send the value
  // through `chrome.runtime.sendMessage`. dApps parse the JSON-RPC shape,
  // not the wrapper. See docs/RPC_PASSTHROUGH_AUDIT.md.
  return withRpcFailover(p => p.send('eth_getBlockByNumber', params), { tag: TAG + ' eth_getBlockByNumber' });
};

const handleEthBlockNumber = async () => {
  const blockNumber = await withRpcFailover(p => p.getBlockNumber(), { tag: TAG + ' eth_blockNumber' });
  return '0x' + blockNumber.toString(16);
};

const handleEthGetBalance = async (params: any) => {
  const tag = TAG + ' | handleEthGetBalance | ';
  try {
    console.log(tag, 'Getting balance for address:', params[0], 'block:', params[1]);
    const balance = await withRpcFailover(p => p.getBalance(params[0], params[1]), { tag: TAG + ' eth_getBalance' });
    console.log(tag, 'Balance retrieved:', balance.toString());
    return '0x' + balance.toString(16);
  } catch (error) {
    console.error(tag, 'Error getting balance:', error);
    throw error;
  }
};

const handleEthGetTransactionReceipt = async (params: any) => {
  // Passthrough raw RPC — see docs/RPC_PASSTHROUGH_AUDIT.md. ethers v6
  // `provider.getTransactionReceipt(...)` returns a `TransactionReceipt`
  // class with `index` (vs spec `transactionIndex`), reshaped `logs[]`,
  // and stripped methods after structured-clone — dApps parse the
  // JSON-RPC spec shape and reject the wrapper.
  return withRpcFailover(p => p.send('eth_getTransactionReceipt', params), { tag: TAG + ' eth_getTransactionReceipt' });
};

const handleEthGetTransactionByHash = async (params: any) => {
  // Passthrough raw RPC — see docs/RPC_PASSTHROUGH_AUDIT.md. ethers v6
  // `provider.getTransaction(...)` returns a `TransactionResponse` class
  // whose field names diverge from the JSON-RPC spec: `gasLimit` vs
  // `gas`, `data` vs `input`, `index` vs `transactionIndex`, nested
  // `signature.{v,r,s}` vs flat. After structured-clone the methods are
  // gone too. This is the polling endpoint Uniswap (and most dApps) use
  // to track a tx after `eth_sendTransaction`; the wrapper shape was
  // breaking that handoff.
  return withRpcFailover(p => p.send('eth_getTransactionByHash', params), { tag: TAG + ' eth_getTransactionByHash' });
};

const handleWeb3ClientVersion = async () => {
  return withRpcFailover(p => p.send('web3_clientVersion', []), { tag: TAG + ' web3_clientVersion' });
};

const handleEthCall = async (params: any) => {
  // ethers v6 provider.call(tx) ignores extra args, dropping blockTag AND
  // stateOverride. Uniswap's pre-quote simulation uses stateOverride to
  // model the not-yet-broadcasted Permit2 approval; if we drop it the
  // simulation reverts and the quote is rejected (/v1/swap returns 404).
  // Passthrough raw RPC so the dApp's params arrive byte-identical.
  return withRpcFailover(p => p.send('eth_call', params), { tag: TAG + ' eth_call' });
};

const handleEthMaxPriorityFeePerGas = async () => {
  const feeData = await withRpcFailover(p => p.getFeeData(), { tag: TAG + ' eth_maxPriorityFeePerGas' });
  return feeData.maxPriorityFeePerGas ? '0x' + feeData.maxPriorityFeePerGas.toString(16) : '0x0';
};

const handleEthMaxFeePerGas = async () => {
  const feeData = await withRpcFailover(p => p.getFeeData(), { tag: TAG + ' eth_maxFeePerGas' });
  return feeData.maxFeePerGas ? '0x' + feeData.maxFeePerGas.toString(16) : '0x0';
};

const handleEthEstimateGas = async (params: any) => {
  // ethers v6 provider.estimateGas(tx) takes 1 arg and drops blockTag.
  // Passthrough raw RPC for spec-compliant behavior.
  return withRpcFailover(p => p.send('eth_estimateGas', params), { tag: TAG + ' eth_estimateGas' });
};

const handleEthGasPrice = async () => {
  const feeData = await withRpcFailover(p => p.getFeeData(), { tag: TAG + ' eth_gasPrice' });
  return feeData.gasPrice ? '0x' + feeData.gasPrice.toString(16) : '0x0';
};

const handleEthFeeHistory = async (params: any) => {
  // Raw passthrough — modern dApps (incl. Uniswap's UI via ethers v6 fee
  // estimator) call eth_feeHistory for percentile-based fee math. Without
  // this case the request hits the default branch and throws "method not
  // supported", forcing the dApp onto a stale eth_gasPrice fallback.
  return withRpcFailover(p => p.send('eth_feeHistory', params), { tag: TAG + ' eth_feeHistory' });
};

const handleEthGetCode = async (params: any) => {
  return withRpcFailover(p => p.getCode(params[0], params[1]), { tag: TAG + ' eth_getCode' });
};

const handleEthGetStorageAt = async (params: any) => {
  // Raw passthrough: ethers v6 renamed `getStorageAt` → `getStorage`,
  // so the helper isn't where we used to call it. Sending the JSON-RPC
  // method directly is byte-exact with what the dApp asked for, and
  // sidesteps the v5/v6 method-name divergence entirely.
  return withRpcFailover(p => p.send('eth_getStorageAt', params), { tag: TAG + ' eth_getStorageAt' });
};

const handleEthGetTransactionCount = async (params: any) => {
  const transactionCount = await withRpcFailover(p => p.getTransactionCount(params[0], params[1]), {
    tag: TAG + ' eth_getTransactionCount',
  });
  return '0x' + transactionCount.toString(16);
};

const handleEthSendRawTransaction = async (params: any) => {
  // Decode-friendly handoff log — captures the dApp-supplied raw tx
  // (already signed externally) BEFORE we relay it to the RPC. Paste
  // params[0] into an EVM tx decoder to inspect its contents.
  console.log(`[HANDOFF] dApp → BEX (eth_sendRawTransaction) rawTx=${params[0]}`);
  // Route through the failover-aware helper so raw signed tx submissions
  // get the same RPC iteration / last-resort fallback / already-known
  // handling as eth_sendTransaction. expectedFrom is unknown (the dApp
  // already signed externally), so the signer-mismatch check is skipped.
  return await broadcastTransaction(params[0]);
};

// Helper function to switch to a provider and update contexts
const switchToProvider = async (currentProvider: any, KEEPKEY_WALLET: any, tag: string) => {
  console.log(tag, 'Switching to provider (raw):', currentProvider);

  if (!currentProvider.caip) {
    throw createProviderRpcError(4900, 'Invalid provider configuration - missing caip');
  }
  if (!currentProvider.networkId) {
    throw createProviderRpcError(4900, 'Invalid provider configuration - missing networkId');
  }

  // Clean provider URLs to handle malformed data from storage or dApps
  const cleanedProvider = {
    ...currentProvider,
    providerUrl: currentProvider.providerUrl?.trim(),
    explorer: currentProvider.explorer?.trim(),
    explorerAddressLink: currentProvider.explorerAddressLink?.trim(),
    explorerTxLink: currentProvider.explorerTxLink?.trim(),
    providers: Array.isArray(currentProvider.providers)
      ? currentProvider.providers.map((url: string) => url?.trim()).filter((url: string) => url && url.length > 0)
      : [],
  };

  // Enrich with icon, pubkeys, and address (same as SET_ASSET_CONTEXT does)
  if (!cleanedProvider.icon) {
    cleanedProvider.icon = networkIdToIcon(cleanedProvider.networkId);
  }
  if (cleanedProvider.networkId.startsWith('eip155')) {
    const allPubkeys = wallet.getPubkeys();
    const evmPubkeys = allPubkeys.filter(
      (pk: any) => pk.networks?.includes('eip155:*') || pk.networks?.includes(cleanedProvider.networkId),
    );
    if (evmPubkeys.length > 0) {
      cleanedProvider.pubkeys = evmPubkeys;
      if (!cleanedProvider.address && evmPubkeys[0]?.address) {
        cleanedProvider.address = evmPubkeys[0].address;
      }
    }
  }

  console.log(tag, 'Cleaned provider URL:', cleanedProvider.providerUrl);

  // Save cleaned provider (this will fix stored data)
  await web3ProviderStorage.saveWeb3Provider(cleanedProvider);
  await assetContextStorage.updateContext(cleanedProvider);

  // Notify extension UI listeners
  chrome.runtime.sendMessage({ type: 'PROVIDER_CHANGED', provider: cleanedProvider });
  chrome.runtime.sendMessage({ type: 'ASSET_CONTEXT_UPDATED', assetContext: cleanedProvider });

  // EIP-1193: Notify dApps via content script relay
  chrome.tabs.query({}, tabs => {
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.tabs
        .sendMessage(tab.id, {
          type: 'CHAIN_CHANGED',
          provider: { chainId: cleanedProvider.chainId },
        })
        .catch(() => {});
      // Also send accountsChanged with current address since chain context may affect visible account
      if (cleanedProvider.address) {
        chrome.tabs
          .sendMessage(tab.id, {
            type: 'ACCOUNTS_CHANGED',
            accounts: [cleanedProvider.address],
          })
          .catch(() => {});
      }
    }
  });
  console.log(tag, 'Chain switched successfully');
};

// Handle wallet_switchEthereumChain - switch to existing chain only
const handleWalletSwitchEthereumChain = async (params: any, KEEPKEY_WALLET: any, requestInfo: any) => {
  const tag = TAG + ' | handleWalletSwitchEthereumChain | ';
  console.log(tag, 'Switch Chain params: ', params);

  if (!params || !params[0] || !params[0].chainId) {
    throw createProviderRpcError(4001, 'Invalid chainId parameter (Required)');
  }

  const chainIdHex = params[0].chainId;
  const chainIdDecimal = parseInt(chainIdHex, 16);
  const networkId = 'eip155:' + chainIdDecimal;
  console.log(tag, 'networkId: ', networkId);

  // 1) User-managed custom chain (rpcUrls overridden in Add Network UI)
  //    — always wins, even if Pioneer also knows the chain. The user
  //    explicitly told us which RPC to use; respect that.
  const storedChainData = await blockchainDataStorage.getBlockchainData(networkId);
  if (storedChainData) {
    console.log(tag, 'Chain found in custom storage, switching...');
    // Records are keyed by networkId but older writes (including our own
    // Pioneer-provision path) didn't embed it, and switchToProvider
    // hard-requires it — stamp the key back onto the record.
    await switchToProvider({ networkId, ...storedChainData }, KEEPKEY_WALLET, tag);
    return null;
  }

  // 2) Pioneer registry — one-step add+switch. Pioneer knows ~196 EVM
  //    chains today; for any of those we provision the provider, persist
  //    to local storage so subsequent switches are zero-RTT, and switch.
  //    No user prompt — the chain is already trusted (Pioneer is our
  //    canonical catalog) and the dApp explicitly asked to switch.
  const pioneerChain = await getChainInfo(networkId);
  if (pioneerChain?.rpc) {
    console.log(tag, 'Chain found in Pioneer registry, provisioning + switching...');
    try {
      await blockchainDataStorage.addBlockchainData(networkId, {
        networkId,
        chainId: pioneerChain.chainId,
        caip: pioneerChain.caip,
        name: pioneerChain.name,
        symbol: pioneerChain.symbol,
        explorer: pioneerChain.explorer,
        explorerAddressLink: pioneerChain.explorerAddressLink,
        explorerTxLink: pioneerChain.explorerTxLink,
        blockExplorerUrls: pioneerChain.explorer ? [pioneerChain.explorer] : [],
        providerUrl: pioneerChain.rpc,
        providers: pioneerChain.rpcs,
        nativeCurrency: {
          name: pioneerChain.symbol || pioneerChain.name,
          symbol: pioneerChain.symbol || 'ETH',
          decimals: pioneerChain.decimals,
        },
        type: 'evm',
      });
      await blockchainStorage.addBlockchain(networkId);
    } catch (e) {
      console.warn(tag, 'Failed to persist Pioneer-discovered chain (continuing with switch anyway):', e);
    }
    await switchToProvider(
      {
        chainId: pioneerChain.chainId,
        caip: pioneerChain.caip,
        networkId,
        name: pioneerChain.name,
        // Carry the explorer tx-link prefix so post-switch sends deep-link
        // the txid on TxidPage instead of showing a bare hash.
        explorerTxLink: pioneerChain.explorerTxLink,
        providerUrl: pioneerChain.rpc,
        providers: pioneerChain.rpcs,
      },
      KEEPKEY_WALLET,
      tag,
    );
    return null;
  }

  // 3) Chain unknown to both local storage AND Pioneer — fall back to
  //    the chain-not-enabled info card and throw 4902. This should only
  //    happen for very obscure / new chains; everything in active use is
  //    in Pioneer's catalog.
  try {
    const eventId = (requestInfo?.id as string) || uuidv4();
    if (requestInfo) requestInfo.id = eventId;
    await requestStorage.addEvent({
      id: eventId,
      networkId,
      chain: 'ethereum',
      href: requestInfo?.href,
      siteUrl: requestInfo?.siteUrl,
      requestInfo,
      type: 'chain_not_enabled',
      request: params,
      unsignedTx: { chainIdHex, chainIdDecimal, networkId },
      status: 'request',
      timestamp: new Date().toISOString(),
    });
    setApprovalBadge(true);
    await openSidePanel(requestInfo);
    chrome.runtime.sendMessage({ type: 'TRANSACTION_CONTEXT_UPDATED', id: eventId }).catch(() => {});
  } catch (e) {
    console.warn(tag, 'Failed to surface chain-not-enabled popup:', e);
  }

  console.log(tag, 'Chain not enabled, returning 4902 error');
  throw createProviderRpcError(
    4902,
    `Unrecognized chain ID "${chainIdHex}". Try adding the chain using wallet_addEthereumChain first.`,
  );
};

// Handle wallet_addEthereumChain - add new chain with user approval
const handleWalletAddEthereumChain = async (
  params: any,
  KEEPKEY_WALLET: any,
  requestInfo: any,
  requireApproval: any,
) => {
  const tag = TAG + ' | handleWalletAddEthereumChain | ';
  console.log(tag, 'Add Chain params: ', params);
  console.log(tag, 'KEEPKEY_WALLET exists:', !!KEEPKEY_WALLET);
  console.log(tag, 'KEEPKEY_WALLET.pioneer exists:', !!KEEPKEY_WALLET?.pioneer);

  if (!params || !params[0] || !params[0].chainId) {
    throw createProviderRpcError(4001, 'Invalid chainId parameter (Required)');
  }

  const chainIdHex = params[0].chainId;
  const chainIdDecimal = parseInt(chainIdHex, 16);
  const chainId = chainIdDecimal.toString();
  const networkId = 'eip155:' + chainIdDecimal;
  console.log(tag, 'Adding Chain networkId: ', networkId);

  // Check if dApp provided RPC URLs (full chain details)
  if (!params[0].rpcUrls || !params[0].rpcUrls[0]) {
    // No RPC URLs provided - cannot add chain without details
    throw createProviderRpcError(
      4001,
      `Missing rpcUrls parameter. To add chain ${chainIdHex}, please provide rpcUrls, chainName, and nativeCurrency.`,
    );
  }

  // Validate required parameters for adding chain
  if (!params[0].chainName) {
    throw createProviderRpcError(4001, 'Missing chainName parameter');
  }
  if (!params[0].nativeCurrency) {
    throw createProviderRpcError(4001, 'Missing nativeCurrency parameter');
  }

  // Build provider config from dApp params
  console.log(tag, 'Adding custom chain:', params[0].chainName);

  // Clean and validate RPC URLs (trim whitespace)
  const cleanRpcUrls = params[0].rpcUrls.map((url: string) => url.trim()).filter((url: string) => url.length > 0);
  if (cleanRpcUrls.length === 0) {
    throw createProviderRpcError(4001, 'Invalid rpcUrls - all URLs are empty after cleaning');
  }

  const cleanExplorer = params[0].blockExplorerUrls?.[0]?.trim() || '';

  const newProvider = {
    explorer: cleanExplorer,
    explorerAddressLink: cleanExplorer ? `${cleanExplorer}/address/` : '',
    explorerTxLink: cleanExplorer ? `${cleanExplorer}/tx/` : '',
    chainId,
    networkId,
    caip: `eip155:${chainIdDecimal}/slip44:60`,
    name: params[0].chainName.trim(),
    type: 'evm',
    identifier: params[0].chainName.trim(),
    nativeCurrency: params[0].nativeCurrency,
    symbol: params[0].nativeCurrency.symbol.trim(),
    precision: params[0].nativeCurrency.decimals,
    providerUrl: cleanRpcUrls[0],
    providers: cleanRpcUrls,
  };

  console.log(tag, 'Cleaned provider config:', newProvider);

  // Require user approval before adding chain. The event id MUST match
  // requestInfo.id — methods.ts:requireApproval() keys its eth_sign_response
  // listener on requestInfo.id, and the sidebar echoes the stored event.id
  // back. The previous code stored a fresh uuid while leaving requestInfo.id
  // alone, so approvals never resolved and every wallet_addEthereumChain
  // silently timed out after 10 minutes. Match the pattern used by
  // handleSigningMethods / handleTransfer below: mutate requestInfo.id to a
  // uuid first (collision-safe across concurrent dApp requests) and then
  // use it as the event id.
  requestInfo.id = uuidv4();
  const approvalEvent = {
    id: requestInfo.id,
    networkId,
    chain: 'ethereum',
    type: 'wallet_addEthereumChain',
    request: params,
    status: 'request' as const,
    timestamp: new Date().toISOString(),
    unsignedTx: null,
    chainName: params[0].chainName,
    chainId: chainIdHex,
    requestInfo,
  };
  await requestStorage.addEvent(approvalEvent);
  const approval = await requireApproval(networkId, requestInfo, 'ethereum', 'wallet_addEthereumChain', params[0]);
  if (!approval?.success) {
    // UI removes the event on reject, but guard against duplicate state if
    // reject came from the approval timeout instead of the user button.
    await requestStorage.removeEventById(requestInfo.id).catch(() => {});
    throw createProviderRpcError(4001, 'User rejected adding the chain');
  }

  // Store the custom chain
  await blockchainStorage.addBlockchain(newProvider.networkId);
  await blockchainDataStorage.addBlockchainData(newProvider.networkId, newProvider);
  console.log(tag, 'Custom chain stored:', newProvider);

  // Switch to the newly added chain
  await switchToProvider(newProvider, KEEPKEY_WALLET, tag);

  // Unlike signing methods this flow has no txHash and no on-device step,
  // so neither signMessage nor sendTransaction emit anything for us. Clean
  // up the pending event ourselves and reuse `signature_complete` — it's
  // the contract the sidebar uses to dismiss the overlay without trying
  // to build a TxidPage (transaction_complete would demand a txHash).
  await requestStorage.removeEventById(requestInfo.id).catch(() => {});
  chrome.runtime
    .sendMessage({
      action: 'signature_complete',
      eventId: requestInfo.id,
    })
    .catch(() => {});

  return null;
};

const handleWalletGetSnaps = async () => {
  return [];
};

const handleWalletWatchAsset = async () => {
  return true;
};

const handleWalletPermissions = async (ADDRESS: string) => {
  return [{ parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [ADDRESS] }] }];
};

const handleEthAccounts = async (ADDRESS: any) => {
  const accounts = ADDRESS ? [ADDRESS] : [];
  return accounts;
};

const handleEthRequestAccounts = async (ADDRESS: any) => {
  const requestAccounts = ADDRESS ? [ADDRESS] : [];
  return requestAccounts;
};

// Symbol/decimals for the tokens a permit names, read from the chain the
// permit is bound to (via the active provider's URLs when that is the same
// chain). Each token settles on its own against ONE shared deadline, so a slow
// RPC delays the approval by at most ~8s and keeps whatever did resolve.
// Anything unresolved stays unknown: the card shows raw units, never a guess.
const TOKEN_META_LIMIT = 8;
const TOKEN_META_DEADLINE_MS = 8000;
const ERC20_META_ABI = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'];

const resolveTokenMeta = async (
  addresses: string[],
  chainId: string | null,
  activeChainId: number | null,
): Promise<Record<string, TokenMeta | null>> => {
  const onActiveChain = chainId === null || chainId === String(activeChainId);
  const read = (address: string): Promise<TokenMeta | null> => {
    const op = async (provider: JsonRpcProvider) => {
      const token = new Contract(address, ERC20_META_ABI, provider);
      // symbol() is optional (bytes32 symbols don't decode); decimals() is not.
      const [symbol, decimals] = await Promise.all([token.symbol().catch(() => null), token.decimals()]);
      return toTokenMeta(symbol, decimals);
    };
    return onActiveChain
      ? withRpcFailover(op, { tag: TAG + ' permit token meta' })
      : withRpcFailoverByNetworkId(`eip155:${chainId}`, op);
  };
  const wanted = addresses.slice(0, TOKEN_META_LIMIT);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), TOKEN_META_DEADLINE_MS);
  });
  const results = await Promise.all(wanted.map(a => Promise.race([read(a).catch(() => null), deadline])));
  clearTimeout(timer);
  return Object.fromEntries(wanted.map((a, i) => [a, results[i]]));
};

const handleSigningMethods = async (
  method: any,
  params: any,
  requestInfo: any,
  ADDRESS: any,
  KEEPKEY_WALLET: any,
  requireApproval: any,
) => {
  const tag = TAG + ` | handleSigningMethods | `;
  console.log(tag, 'method:', method);
  console.log(tag, 'params:', params);
  const currentProvider = await web3ProviderStorage.getWeb3Provider();
  console.log(tag, 'currentProvider:', currentProvider);

  const networkId = currentProvider?.networkId || caipToNetworkId(currentProvider?.caip || 'eip155:1/slip44:60');
  console.log(tag, 'networkId:', networkId);
  if (!networkId) throw Error('Failed to set context before sending!');
  // Require user approval
  const unsignedTx = params[0];
  if (method === 'eth_sendTransaction' || method === 'eth_signTransaction') {
    // Refuse before the card opens: it would show the provider chain, not the dApp's.
    assertDappChainMatchesProvider(unsignedTx?.chainId, currentProvider);
  }
  requestInfo.id = uuidv4();

  // Compute the fee-floor warning ONCE up front so the side-panel can render
  // the banner without doing its own RPC. Only meaningful for tx-signing
  // methods (eth_sendTransaction / eth_signTransaction); message-signing
  // flows have no fees to warn about. Also probes nonce state in the same
  // round-trip — pending vs latest tells us whether this tx will replace
  // an in-flight one (the EIP-1559 replacement-underpriced footgun).
  let feeWarning: FeeWarning | null = null;
  let nonceInfo: { latest: number; pending: number; willReplace: boolean } | null = null;
  if ((method === 'eth_sendTransaction' || method === 'eth_signTransaction') && unsignedTx) {
    try {
      const fromAddr = unsignedTx.from || ADDRESS;
      // Run all four reads against the same provider per failover
      // attempt — cleaner UX than splitting them across URLs (which
      // would risk inconsistent baseFee/nonce snapshots) and the
      // payload is small enough that retrying the bundle is cheap.
      const [feeData, latestBlock, latestNonce, pendingNonce] = await withRpcFailover(
        p =>
          Promise.all([
            p.getFeeData(),
            p.getBlock('latest'),
            fromAddr ? p.getTransactionCount(fromAddr, 'latest') : Promise.resolve(0),
            fromAddr ? p.getTransactionCount(fromAddr, 'pending') : Promise.resolve(0),
          ]),
        { tag: TAG + ' fee-warning preflight' },
      );
      feeWarning = buildFeeWarning({
        chainId: unsignedTx.chainId ?? currentProvider?.chainId ?? 1,
        dappMaxFeePerGas: unsignedTx.maxFeePerGas,
        dappMaxPriorityFeePerGas: unsignedTx.maxPriorityFeePerGas,
        baseFeeWei: latestBlock?.baseFeePerGas ?? null,
        oracleMaxFeePerGas: feeData.maxFeePerGas ?? null,
        oracleMaxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? null,
      });
      if (feeWarning) console.log(tag, 'fee warning attached:', feeWarning);
      // Pending > latest means there's already a tx queued at nonce=latest,
      // and the new tx (whose nonce we'll derive at sign time, also from
      // 'pending') will be the *next* slot. willReplace flags the case
      // where the dApp explicitly set a nonce equal to a pending one.
      const dappNonce =
        unsignedTx.nonce && typeof unsignedTx.nonce === 'string'
          ? parseInt(unsignedTx.nonce.replace(/^0x/, ''), 16)
          : null;
      const willReplace = dappNonce !== null && dappNonce < pendingNonce;
      nonceInfo = { latest: latestNonce, pending: pendingNonce, willReplace };
      console.log(tag, 'nonce info:', nonceInfo);
    } catch (e) {
      // Don't block signing on a failed fee oracle — degrade silently.
      console.warn(tag, 'fee/nonce probe failed:', e);
    }
  }

  // Typed data reaches the device as two hashes (EthereumSignTypedHash), so
  // the approval card is the only readable view: decode it here, as the
  // vault's hasher will read it (see evmTypedData.ts). A legacy-v1 or
  // malformed payload is refused before any approval is shown.
  let typedDataSummary: TypedDataSummary | null = null;
  if (method.startsWith('eth_signTypedData')) {
    const extracted = extractTypedData(params);
    if (!extracted.ok) throw createProviderRpcError(extracted.code, extracted.message);
    const activeChainId = parseChainId(currentProvider?.chainId);
    const summary = summarizeTypedData(extracted.typedData, { activeChainId, nowSec: Date.now() / 1000 });
    const meta = await resolveTokenMeta(permitTokenAddresses(summary), summary.chainId, activeChainId);
    typedDataSummary = withTokenMetadata(summary, meta);
  }

  // Vault owns transaction meaning. Ask for its canonical report instead of
  // duplicating protocol/ABI decoders in the extension. This endpoint is
  // transaction-only; message and typed-data signing retain their dedicated UI.
  let clearSignReport: ClearSignReport | undefined;
  let clearSignReportError: string | undefined;
  let revertWarning: string | undefined;
  if ((method === 'eth_sendTransaction' || method === 'eth_signTransaction') && unsignedTx) {
    try {
      const rawChainId = unsignedTx.chainId ?? currentProvider?.chainId ?? String(networkId).split(':')[1];
      const chainId =
        typeof rawChainId === 'string' && rawChainId.startsWith('0x') ? parseInt(rawChainId, 16) : Number(rawChainId);
      // The report fingerprint must describe the request that will actually be
      // signed, including wallet-owned nonce, gas and fee fields.
      unsignedTx.chainId = rawChainId;
      unsignedTx.from = unsignedTx.from || ADDRESS;
      try {
        await finalizeEvmTransactionFields(unsignedTx, tag);
      } catch (e) {
        // Gas estimation reverted: tell the user on the card, plainly,
        // instead of burying it in the report error.
        if (!isRevertError(e)) throw e;
        revertWarning = revertCardMessage(e);
        console.warn(tag, 'simulation reverted:', (e as any)?.message || e);
      }
      clearSignReport = await getClearSignReport({
        chain: 'evm',
        chainId,
        from: unsignedTx.from || ADDRESS,
        ...(unsignedTx.to ? { to: unsignedTx.to } : {}),
        ...(unsignedTx.data || unsignedTx.input ? { data: unsignedTx.data || unsignedTx.input } : {}),
        ...(unsignedTx.value ? { value: unsignedTx.value } : {}),
        ...(unsignedTx.nonce ? { nonce: unsignedTx.nonce } : {}),
        ...(unsignedTx.gas || unsignedTx.gasLimit ? { gas: unsignedTx.gas || unsignedTx.gasLimit } : {}),
        ...(unsignedTx.gasPrice ? { gasPrice: unsignedTx.gasPrice } : {}),
        ...(unsignedTx.maxFeePerGas ? { maxFeePerGas: unsignedTx.maxFeePerGas } : {}),
        ...(unsignedTx.maxPriorityFeePerGas ? { maxPriorityFeePerGas: unsignedTx.maxPriorityFeePerGas } : {}),
      });
    } catch (e: any) {
      clearSignReportError = e?.message || String(e);
      console.warn(tag, 'ClearSign report unavailable:', clearSignReportError);
    }
  }

  // ERC-4361 domain binding (siwe.ts). Keep the param slot in sync with what
  // processApprovedEvent signs: personal_sign params[0], eth_sign params[1].
  // origin is the Chrome-derived one (senderSite.ts), never the page's claim.
  let siwe: SiweCheck | null = null;
  if (method === 'personal_sign' || method === 'eth_sign') {
    siwe = checkSiwe(eip191Text(method === 'personal_sign' ? params[0] : params[1]), {
      origin: requestInfo.origin ?? null,
    });
  }

  const event = {
    id: requestInfo.id,
    networkId,
    href: requestInfo.href,
    language: requestInfo.language,
    platform: requestInfo.platform,
    referrer: requestInfo.referrer,
    requestTime: requestInfo.requestTime,
    scriptSource: requestInfo.scriptSource,
    siteUrl: requestInfo.siteUrl,
    userAgent: requestInfo.userAgent,
    injectScriptVersion: requestInfo.version,
    chain: 'ethereum', //TODO I dont like this
    requestInfo,
    unsignedTx,
    feeWarning, // null when fees are fine; otherwise side-panel renders the banner
    nonceInfo, // null on non-tx flows; { latest, pending, willReplace } otherwise
    typedDataSummary, // null except eth_signTypedData*; the card renders it
    clearSignReport,
    clearSignReportError,
    revertWarning, // set when the chain says this tx would revert (gas estimate)
    siwe, // null unless a personal_sign/eth_sign message is a Sign-In with Ethereum
    type: method,
    request: params,
    status: 'request',
    timestamp: new Date().toISOString(),
  };
  console.log(tag, 'Requesting approval for event:', event);
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  //@ts-expect-error
  const eventSaved = await requestStorage.addEvent(event);
  console.log(tag, 'eventSaved:', eventSaved);
  if (!eventSaved) throw Error('Failed to create event!');

  const result = await requireApproval(networkId, requestInfo, 'ethereum', method, params[0]);
  console.log(tag, 'requireApproval result:', result);

  if (result.success) {
    // Same rule as the card (agent approvals skip the card): a reverting tx has no
    // final fee fields, so it would fail the report check only after the device signed.
    if (revertWarning) throw createProviderRpcError(4200, `This transaction would fail on-chain: ${revertWarning}`);
    //TODO reload the params from storage (it may have updated!)
    const approvalResponse = await processApprovedEvent(method, params, KEEPKEY_WALLET, ADDRESS, requestInfo.id);
    return approvalResponse;
  } else {
    throw createProviderRpcError(4200, 'User denied transaction');
  }
};

const convertToHex = (amountInEther: string) => {
  const amountInWei = parseEther(amountInEther || '0');
  return '0x' + amountInWei.toString(16);
};

/**
 * Fee fields for the wallet-chosen path — used when the dApp supplied no
 * fee fields at all. Raw eth_gasPrice can lag the head block and land
 * BELOW the current base fee (seen 2026-06-12: gasPrice 0.119 gwei vs
 * baseFee 0.139 gwei → legacy tx stuck pending), so floor against the
 * per-chain feeFloors + live base fee. Prefers EIP-1559 when the node
 * reports it.
 */
const walletChosenFees = async (
  chainId: string | number,
  tag: string,
): Promise<{ maxFeePerGas?: string; maxPriorityFeePerGas?: string; gasPrice?: string }> => {
  const [feeData, latestBlock] = await withRpcFailover(p => Promise.all([p.getFeeData(), p.getBlock('latest')]), {
    tag: tag + ' walletChosenFees',
  });
  const baseFee: bigint | null = latestBlock?.baseFeePerGas ?? null;
  const floor = getFeeFloor(chainId, baseFee);

  if (feeData.maxFeePerGas != null) {
    const tipFloor = getPriorityFeeFloor(chainId);
    const oracleTip = feeData.maxPriorityFeePerGas ?? 0n;
    const tip = oracleTip > tipFloor ? oracleTip : tipFloor;
    // maxFee must leave the full tip on top of baseFee, or EIP-1559
    // squeezes the effective tip below the floor we just enforced.
    const headroomFloor = (baseFee ?? 0n) + tip;
    let maxFee = feeData.maxFeePerGas > floor ? feeData.maxFeePerGas : floor;
    if (maxFee < headroomFloor) maxFee = headroomFloor;
    return {
      maxFeePerGas: '0x' + maxFee.toString(16),
      maxPriorityFeePerGas: '0x' + tip.toString(16),
    };
  }

  const gasPrice = feeData.gasPrice ?? 0n;
  const floored = gasPrice > floor ? gasPrice : floor;
  return { gasPrice: '0x' + floored.toString(16) };
};

/** Fill every wallet-owned transaction field before ClearSign preview. */
const finalizeEvmTransactionFields = async (transaction: any, tag: string): Promise<void> => {
  if (!transaction.nonce) {
    const nonce = await withRpcFailover(p => p.getTransactionCount(transaction.from, 'pending'), {
      tag: tag + ' nonce',
    });
    transaction.nonce = '0x' + nonce.toString(16);
  }
  if (!transaction.gasLimit && transaction.gas) transaction.gasLimit = transaction.gas;
  if (!transaction.gasLimit) {
    const estimated = await withRpcFailover(
      p =>
        p.estimateGas({
          from: transaction.from,
          to: transaction.to,
          data: transaction.data || transaction.input,
          value: transaction.value || '0x0',
        }),
      { tag: tag + ' estimateGas' },
    );
    const buffered = BigInt(estimated) + BigInt(estimated) / 5n;
    transaction.gasLimit = '0x' + (buffered > 10_000_000n ? 10_000_000n : buffered).toString(16);
  }
  if (!transaction.maxFeePerGas && !transaction.maxPriorityFeePerGas && !transaction.gasPrice) {
    Object.assign(transaction, await walletChosenFees(transaction.chainId, tag));
  }
};

// For 'transfer', build transaction info before calling requireApproval
const handleTransfer = async (
  params: any,
  requestInfo: any,
  ADDRESS: any,
  KEEPKEY_WALLET: any,
  requireApproval: any,
) => {
  const tag = TAG + ' | handleTransfer | ';
  console.log(tag, 'method: transfer');
  console.log(tag, 'params:', params);
  console.log(tag, 'requestInfo:', requestInfo);

  const currentProviderCtx = await web3ProviderStorage.getWeb3Provider();
  // Everything below (chainId, nonce, gas, fees, broadcast RPCs) comes from
  // the stored provider, so refuse unless it is the chain being sent on.
  assertProviderMatchesCaip(params[0]?.caip, currentProviderCtx);
  const caip = currentProviderCtx?.caip || 'eip155:1/slip44:60';
  const networkId = currentProviderCtx?.networkId || caipToNetworkId(caip);
  console.log(tag, 'networkId:', networkId);
  if (!networkId) throw Error('Failed to set context before sending!');

  // Build EVM transfer locally
  const amountWei = '0x' + parseEther(params[0].amount?.amount || params[0].amount || '0').toString(16);
  const chainId = currentProviderCtx?.chainId || '1';

  requestInfo.id = uuidv4();

  const unsignedTx: any = {
    from: ADDRESS,
    to: params[0].recipient || params[0].to,
    value: amountWei,
    chainId,
    data: '0x',
  };

  // Each read fails over independently — see signTransaction for the
  // same pattern. 'pending' nonce so an in-flight tx from this account
  // doesn't get reused.
  const nonce = await withRpcFailover(p => p.getTransactionCount(ADDRESS, 'pending'), {
    tag: tag + ' transfer.nonce',
  });
  unsignedTx.nonce = '0x' + nonce.toString(16);
  try {
    let estimatedGas = await withRpcFailover(
      p => p.estimateGas({ from: ADDRESS, to: unsignedTx.to, value: unsignedTx.value }),
      { tag: tag + ' transfer.estimateGas' },
    );
    const gasBuffer = BigInt(estimatedGas) / BigInt(5);
    estimatedGas = BigInt(estimatedGas) + gasBuffer;
    unsignedTx.gasLimit = '0x' + estimatedGas.toString(16);
  } catch (e) {
    unsignedTx.gasLimit = '0x' + BigInt(21000).toString(16);
  }
  Object.assign(unsignedTx, await walletChosenFees(chainId, tag + ' transfer'));

  console.log(tag, 'unsignedTx:', unsignedTx);
  requestInfo.unsignedTx = unsignedTx;
  await requestStorage.updateEventById(requestInfo.id, requestInfo);

  const event = {
    id: requestInfo.id,
    networkId,
    href: requestInfo.href,
    language: requestInfo.language,
    platform: requestInfo.platform,
    referrer: requestInfo.referrer,
    requestTime: requestInfo.requestTime,
    scriptSource: requestInfo.scriptSource,
    siteUrl: requestInfo.siteUrl,
    userAgent: requestInfo.userAgent,
    injectScriptVersion: requestInfo.version,
    chain: 'ethereum', //TODO I dont like this
    requestInfo,
    unsignedTx,
    type: 'transfer',
    request: params,
    status: 'request',
    timestamp: new Date().toISOString(),
  };
  console.log(tag, 'Requesting approval for event:', event);
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  //@ts-expect-error
  const eventSaved = await requestStorage.addEvent(event);
  console.log(tag, 'eventSaved:', eventSaved);
  if (!eventSaved) throw Error('Failed to create event!');

  // Now call requireApproval with the transaction info
  const result = await requireApproval(networkId, requestInfo);

  console.log(tag, 'requireApproval result:', result);
  //get payload from storage
  const response = await requestStorage.getEventById(requestInfo.id);
  console.log(tag, 'response:', response);
  if (!response) throw Error('Failed to load event for signing!');

  if (result.success && response.unsignedTx) {
    console.log(tag, 'FINAL: unsignedTx: ', response.unsignedTx);

    // The approval can sit open for minutes; if the provider was switched
    // meanwhile, broadcast would go to another chain's RPCs. Re-check first.
    assertProviderMatchesCaip(params[0]?.caip, await web3ProviderStorage.getWeb3Provider());

    // Sign using vault SDK directly
    const signedTx = await signTransaction(response.unsignedTx, KEEPKEY_WALLET, requestInfo.id);
    console.log(tag, 'signedTx:', signedTx);

    // Update storage with signed transaction
    requestInfo.signedTx = signedTx;
    await requestStorage.updateEventById(requestInfo.id, requestInfo);

    // Broadcast the transaction
    const txid = await broadcastTransaction(signedTx, response.unsignedTx?.from);
    console.log(tag, 'txid:', txid);

    // Update storage with transaction hash
    requestInfo.txid = txid;
    await requestStorage.updateEventById(requestInfo.id, requestInfo);

    // Notify transaction completion
    chrome.runtime.sendMessage({
      action: 'transaction_complete',
      eventId: requestInfo.id,
      txHash: txid,
      explorerTxLink: currentProviderCtx?.explorerTxLink,
      networkId,
    });

    return txid;
  } else {
    throw createProviderRpcError(4200, 'User denied transaction');
  }
};

// Main handler function
export const handleEthereumRequest = async (
  method: string,
  params: any[],
  requestInfo: any,
  ADDRESS: string,
  KEEPKEY_WALLET: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  const tag = ' | handleEthereumRequest | ';
  console.log(tag, 'method: ', method);

  switch (method) {
    case 'eth_chainId':
      return await handleEthChainId();

    case 'net_version':
      return await handleNetVersion();

    case 'eth_getBlockByNumber':
      return await handleEthGetBlockByNumber(params);

    case 'eth_blockNumber':
      return await handleEthBlockNumber();

    case 'eth_getBalance':
      return await handleEthGetBalance(params);

    case 'eth_getTransactionReceipt':
      return await handleEthGetTransactionReceipt(params);

    case 'eth_getTransactionByHash':
      return await handleEthGetTransactionByHash(params);

    case 'web3_clientVersion':
      return await handleWeb3ClientVersion();

    case 'eth_call':
      return await handleEthCall(params);

    case 'eth_maxPriorityFeePerGas':
      return await handleEthMaxPriorityFeePerGas();

    case 'eth_maxFeePerGas':
      return await handleEthMaxFeePerGas();

    case 'eth_estimateGas':
      return await handleEthEstimateGas(params);

    case 'eth_gasPrice':
      return await handleEthGasPrice();

    case 'eth_feeHistory':
      return await handleEthFeeHistory(params);

    case 'eth_getCode':
      return await handleEthGetCode(params);

    case 'eth_getStorageAt':
      return await handleEthGetStorageAt(params);

    case 'eth_getTransactionCount':
      return await handleEthGetTransactionCount(params);

    case 'eth_sendRawTransaction':
      return await handleEthSendRawTransaction(params);

    case 'wallet_switchEthereumChain':
      return await handleWalletSwitchEthereumChain(params, KEEPKEY_WALLET, requestInfo);

    case 'wallet_addEthereumChain':
      return await handleWalletAddEthereumChain(params, KEEPKEY_WALLET, requestInfo, requireApproval);

    case 'wallet_getSnaps':
      return await handleWalletGetSnaps();

    case 'wallet_watchAsset':
      return await handleWalletWatchAsset();

    case 'wallet_getPermissions':
      return await handleWalletPermissions(ADDRESS);

    case 'wallet_requestPermissions':
      // dApp "switch account" (Uniswap et al.). ponytail: no in-request picker —
      // open the side panel, whose account dropdown fires accountsChanged on a
      // pick. Build a real picker if dApps need the answer in this response.
      await openSidePanel(requestInfo);
      return await handleWalletPermissions(ADDRESS);

    case 'wallet_getCapabilities':
      return walletGetCapabilities(params);

    case 'request_accounts':
    case 'eth_accounts':
      return await handleEthAccounts(ADDRESS);

    case 'eth_requestAccounts':
      return await handleEthRequestAccounts(ADDRESS);

    case 'eth_sendTransaction':
    case 'eth_signTransaction':
    case 'personal_sign':
    case 'eth_sign':
    case 'eth_signTypedData':
    case 'eth_signTypedData_v3':
    case 'eth_signTypedData_v4':
      return await handleSigningMethods(method, params, requestInfo, ADDRESS, KEEPKEY_WALLET, requireApproval);

    case 'transfer':
      return await handleTransfer(params, requestInfo, ADDRESS, KEEPKEY_WALLET, requireApproval);

    case 'eth_getEncryptionPublicKey':
      throw createProviderRpcError(4200, 'Method eth_getEncryptionPublicKey not supported');

    // EIP-5792 batching is not implemented — see eip5792.ts for why the wording matters.
    case 'wallet_sendCalls':
    case 'wallet_getCallsStatus':
    case 'wallet_showCallsStatus':
      throw createProviderRpcError(4200, methodNotAvailableMessage(method));

    default:
      throw createProviderRpcError(4200, `Method ${method} not supported`);
  }
};

// Helper functions for processing approvals and signing

const processApprovedEvent = async (method: string, params: any, KEEPKEY_WALLET: any, ADDRESS: string, id: string) => {
  try {
    console.log(TAG, 'processApprovedEvent method:', method);
    console.log(TAG, 'processApprovedEvent params:', params);

    let result;
    switch (method) {
      // Keep these message slots in sync with the SIWE check in
      // handleSigningMethods, or the panel checks one text and the device signs another.
      case 'personal_sign':
        // EIP-191 personal_sign: params = [message, address]. Prefer the dApp-supplied
        // address so multi-account wallets sign with the correct derivation path.
        result = await signMessage(params[0], KEEPKEY_WALLET, params[1] || ADDRESS, id);
        break;
      case 'eth_sign':
        result = await signMessage(params[1], KEEPKEY_WALLET, params[0], id);
        break;
      case 'eth_sendTransaction':
        result = await sendTransaction(params, KEEPKEY_WALLET, ADDRESS, id);
        break;
      case 'eth_signTypedData':
      case 'eth_signTypedData_v3':
      case 'eth_signTypedData_v4':
        result = await signTypedData(params, KEEPKEY_WALLET, ADDRESS, id);
        break;
      case 'eth_signTransaction': {
        // Mirror sendTransaction's pre-flight: pin chainId/from from the
        // active provider/account, then apply any feeChoice the user picked
        // in the side-panel fee-warning banner. Without this, `Use suggested`
        // and `Custom…` are no-ops for eth_signTransaction (regression
        // surfaced in PR #55 review).
        const tx = params[0];
        const currentProvider = await web3ProviderStorage.getWeb3Provider();
        // Re-check: the provider can change while the approval card is open.
        assertDappChainMatchesProvider(tx.chainId, currentProvider);
        if (currentProvider?.chainId) tx.chainId = currentProvider.chainId;
        tx.from = ADDRESS;
        await applyFeeChoiceFromStorage(tx, id, ' | eth_signTransaction | ');
        result = await signTransaction(tx, KEEPKEY_WALLET, id);
        break;
      }
      default:
        console.error(TAG, `Unsupported event type: ${method}`);
        throw createProviderRpcError(4200, `Method ${method} not supported`);
    }

    console.log(TAG, `Returning result for method ${method}:`, result);
    return result;
  } catch (error) {
    console.error(TAG, 'Error processing approved event:', error);
    throw error; // Re-throw the error so it can be handled upstream if needed
  }
};

const signMessage = async (message: any, KEEPKEY_WALLET: any, ADDRESS: string, eventId?: string) => {
  const tag = TAG + ' [signMessage] ';
  try {
    console.log(tag, '**** message: ', message);
    console.log(tag, '**** ADDRESS: ', ADDRESS);

    const sdk = wallet.getSdk();
    const signatureHex = await signEthereumMessage(sdk, wallet.getPubkeys(), ADDRESS, message);

    // Notify popup that signature is complete
    signatureComplete(eventId, { signature: signatureHex });

    return signatureHex;
  } catch (e) {
    console.error(e);

    if ((e as ProviderRpcError)?.code === 4100) throw e;

    // Extract meaningful error message
    const errorMessage = (e as any)?.message || JSON.stringify(e);

    // Transform device-specific errors to user-friendly messages
    if (errorMessage.includes('unrecognized address')) {
      throw createProviderRpcError(4000, 'Please restart KeepKey Desktop, invalid state');
    } else if (errorMessage.includes('device not found') || errorMessage.includes('disconnected')) {
      throw createProviderRpcError(4000, 'KeepKey device not detected. Please check your USB connection.');
    } else if (errorMessage.includes('user rejected') || errorMessage.includes('cancelled')) {
      throw createProviderRpcError(4001, 'User rejected the signature request.');
    } else if (errorMessage.includes('timeout')) {
      throw createProviderRpcError(4000, 'KeepKey Desktop communication timed out. Please try again.');
    }

    // Generic fallback with original error
    throw createProviderRpcError(4000, `Error signing message: ${errorMessage}`);
  }
};

const signTransaction = async (transaction: any, KEEPKEY_WALLET: any, eventId?: string) => {
  const tag = ' | signTransaction | ';
  try {
    console.log(tag, '**** transaction: ', transaction);
    if (!transaction.from) throw createProviderRpcError(4000, 'Invalid transaction: missing from');
    if (!transaction.to) throw createProviderRpcError(4000, 'Invalid transaction: missing to');
    if (!transaction.chainId) throw createProviderRpcError(4000, 'Invalid transaction: missing chainId');

    // Each preflight RPC call is wrapped in withRpcFailover so a
    // rate-limited URL doesn't break signing before broadcast can help.
    // Calls are independent; nonce / gas / fee don't have to come from
    // the same RPC — any working candidate is fine.

    let nonce;
    if (!transaction.nonce) {
      // Use 'pending' so we count any in-mempool tx from this account.
      // 'latest' would only see confirmed txs — re-attempting a swap while
      // a prior attempt is still pending would reuse the same nonce, hit
      // EIP-1559's replacement-underpriced rule (need +10% on both fees),
      // and silently sit in mempool until evicted. That's exactly the
      // "pending forever, eth_getTransactionByHash returns null" symptom.
      nonce = await withRpcFailover(p => p.getTransactionCount(transaction.from, 'pending'), {
        tag: tag + ' nonce',
      });
      transaction.nonce = '0x' + nonce.toString(16);
    }

    // JSON-RPC eth_sendTransaction params use `gas` (per spec); ethers and
    // some legacy callers also send `gasLimit`. Honor either before falling
    // through to estimation — re-estimating when the dApp already sized the
    // call risks underprovisioning complex routes (e.g. Universal Router).
    if (!transaction.gasLimit && transaction.gas) {
      transaction.gasLimit = transaction.gas;
    }

    if (!transaction.gasLimit) {
      console.log(tag, 'No gas limit provided, estimating...');
      try {
        console.log('estimateGasPayload: ', {
          from: transaction.from,
          to: transaction.to,
          data: transaction.data,
          value: transaction.value,
        });

        // Include value: payable calls that check msg.value revert when
        // estimated with 0 and would fall through to the blind 400k limit.
        let estimatedGas: any = await withRpcFailover(
          p =>
            p.estimateGas({
              from: transaction.from,
              to: transaction.to,
              data: transaction.data,
              value: transaction.value,
            }),
          { tag: tag + ' estimateGas' },
        );

        console.log(tag, 'Estimated gas:', estimatedGas.toString());

        // Always add 20% buffer to prevent out of gas errors
        const gasBuffer = BigInt(estimatedGas) / BigInt(5); // 20% buffer
        estimatedGas = BigInt(estimatedGas) + gasBuffer;
        console.log(tag, `Added 20% buffer: ${estimatedGas.toString()}`);

        // Ensure minimum gas limit of 21,000 (simple transfer)
        const MIN_GAS = BigInt(21000);
        if (estimatedGas < MIN_GAS) {
          console.warn(tag, `Estimated gas too low (${estimatedGas.toString()}). Using minimum of ${MIN_GAS}.`);
          estimatedGas = MIN_GAS;
        }

        // Cap at 10 million gas (most reasonable transactions should be under this)
        const MAX_GAS = BigInt(10000000);
        if (estimatedGas > MAX_GAS) {
          console.warn(tag, `Estimated gas exceeds max limit (${estimatedGas.toString()}). Capping at ${MAX_GAS}.`);
          estimatedGas = MAX_GAS;
        }

        transaction.gasLimit = '0x' + estimatedGas.toString(16); // Convert to hex
        console.log(tag, `Final gas limit: ${estimatedGas.toString()}`);
      } catch (e) {
        console.error(tag, 'Gas estimation failed:', e);
        // A revert is the chain saying this call fails: signing it with a
        // blind 400k limit would only burn gas. Refuse with the reason.
        if (isRevertError(e)) throw createProviderRpcError(4000, revertMessage(e), undefined, 'reverted');
        // Use a reasonable fallback for complex transactions (with 20% buffer already included)
        const fallbackGas = BigInt(400000); // 400k should handle most complex swaps
        console.warn(tag, `Using fallback gas limit: ${fallbackGas.toString()}`);
        transaction.gasLimit = '0x' + fallbackGas.toString(16);
      }
    }

    const input: any = {
      from: transaction.from,
      addressNList: getAddressNListForAddress(transaction.from),
      data: transaction.data || '0x',
      nonce: transaction.nonce,
      gasLimit: transaction.gasLimit,
      gas: transaction.gasLimit,
      value: transaction.value || '0x0',
      to: transaction.to,
      chainId: transaction.chainId,
    };

    // Set fee data
    if (transaction.maxFeePerGas && transaction.maxPriorityFeePerGas) {
      input.maxFeePerGas = transaction.maxFeePerGas;
      input.maxPriorityFeePerGas = transaction.maxPriorityFeePerGas;
    } else if (transaction.gasPrice) {
      input.gasPrice = transaction.gasPrice;
    } else {
      // dApp gave no fee fields — wallet picks, with floors applied.
      Object.assign(input, await walletChosenFees(transaction.chainId, tag));
    }

    console.log(`${tag} Final input: `, input);
    const sdk = wallet.getSdk();
    const output = await wallet.signViaVault('/eth/sign-transaction', input);
    if (eventId) {
      const event = await requestStorage.getEventById(eventId);
      const clearSignVerification = assertMatchingClearSignReport(event?.clearSignReport, output?.clearSignReport);
      await requestStorage.updateEventById(eventId, {
        clearSignVerification,
        ...(output?.clearSignReport ? { clearSignReport: output.clearSignReport } : {}),
      });
    }
    console.log(`${tag} Transaction output: `, output);

    // Decode-friendly handoff log. Paste `serialized` into any EVM tx
    // decoder (e.g. https://flightwallet.github.io/decode-eth-tx/) to
    // diff against the dApp's expectations. Also logs the structured
    // input so the unsigned tx is recoverable without RLP-parsing.
    console.log(
      `[HANDOFF] vault → BEX (eth_signTransaction)\n  input=${JSON.stringify(input)}\n  serialized=${output.serialized}\n  r=${output.r} s=${output.s} v=${output.v}`,
    );

    return output.serialized;
  } catch (e) {
    console.error(`${tag} Error: `, e);
    if ((e as ProviderRpcError)?.kind === 'reverted') throw e;

    // Extract meaningful error message
    const errorMessage = (e as any)?.message || JSON.stringify(e);

    // Transform device-specific errors to user-friendly messages
    if (errorMessage.includes('unrecognized address')) {
      throw createProviderRpcError(4000, 'Please restart KeepKey Desktop, invalid state');
    } else if (errorMessage.includes('device not found') || errorMessage.includes('disconnected')) {
      throw createProviderRpcError(4000, 'KeepKey device not detected. Please check your USB connection.');
    } else if (errorMessage.includes('user rejected') || errorMessage.includes('cancelled')) {
      throw createProviderRpcError(4001, 'User rejected the transaction.');
    } else if (errorMessage.includes('insufficient funds')) {
      throw createProviderRpcError(4000, 'Insufficient balance to complete this transaction.');
    } else if (errorMessage.includes('timeout')) {
      throw createProviderRpcError(4000, 'KeepKey Desktop communication timed out. Please try again.');
    }

    // Generic fallback with original error
    throw createProviderRpcError(4000, `Error signing transaction: ${errorMessage}`);
  }
};

const signTypedData = async (params: any, KEEPKEY_WALLET: any, ADDRESS: string, eventId?: string) => {
  const tag = ' | signTypedData | ';
  // The same extractor the approval summary used, so the device signs the
  // payload the user was shown. Outside the try: its errors are already
  // dApp-facing and must not be rewrapped as signing failures.
  const extracted = extractTypedData(params);
  if (!extracted.ok) throw createProviderRpcError(extracted.code, extracted.message);
  try {
    console.log(tag, '**** params: ', params);
    const { domain, types, message, primaryType } = extracted.typedData;
    const HDWalletPayload = {
      address: ADDRESS,
      addressNList: getAddressNListForAddress(ADDRESS),
      typedData: { domain, types, message, primaryType },
    };
    console.log(tag, '**** HDWalletPayload: ', HDWalletPayload);
    console.log(tag, '**** HDWalletPayload: ', JSON.stringify(HDWalletPayload));
    const sdk = wallet.getSdk();
    const signedMessage = await wallet.signViaVault('/eth/sign-typed-data', HDWalletPayload);
    console.log('[HANDOFF] vault → BEX (eth_signTypedData_v4 raw):', JSON.stringify(signedMessage));

    // EIP-1193: eth_signTypedData_v4 must return hex signature string, not object.
    // Vault SDK returns { address, signature } — extract just the signature.
    const signatureHex = signedMessage?.signature || signedMessage;
    const sigType = typeof signatureHex;
    const sigLen = sigType === 'string' ? signatureHex.length : 'n/a';
    console.log(
      `[HANDOFF] BEX → dApp (eth_signTypedData_v4 final): type=${sigType} len=${sigLen} value=${signatureHex}`,
    );

    // Notify popup that signature is complete
    signatureComplete(eventId, { signature: signatureHex });

    return signatureHex;
  } catch (e) {
    console.error(`${tag} Error: `, e);
    if ((e as ProviderRpcError)?.kind === 'reverted') throw e;

    // Extract meaningful error message
    const errorMessage = (e as any)?.message || JSON.stringify(e);

    // Transform device-specific errors to user-friendly messages
    if (errorMessage.includes('unrecognized address')) {
      throw createProviderRpcError(4000, 'Please restart KeepKey Desktop, invalid state');
    } else if (errorMessage.includes('device not found') || errorMessage.includes('disconnected')) {
      throw createProviderRpcError(4000, 'KeepKey device not detected. Please check your USB connection.');
    } else if (errorMessage.includes('user rejected') || errorMessage.includes('cancelled')) {
      throw createProviderRpcError(4001, 'User rejected the typed data signature.');
    } else if (errorMessage.includes('timeout')) {
      throw createProviderRpcError(4000, 'KeepKey Desktop communication timed out. Please try again.');
    }

    // Generic fallback with original error
    throw createProviderRpcError(4000, `Error signing typed data: ${errorMessage}`);
  }
};

/**
 * Schedule a one-shot check that the broadcast tx is actually visible
 * to our RPC. We've seen low-tip txs accepted by the entry node, never
 * propagated to miners, and silently evicted within ~30s. The dApp polls
 * eth_getTransactionByHash through us and gets null forever. This logs
 * a clear warning and emits a runtime message so the side-panel (or any
 * listener) can surface it. See RETRO_uniswap_swap_dropped_tx.md.
 *
 * Best-effort via setTimeout. Both 8s and 45s checks fire only if the
 * MV3 service worker is still alive at delay time. The 8s check almost
 * always hits because the broadcast just happened. The 45s check fires
 * during active dApp interaction (block polling / eth_chainId pings
 * keep the SW warm) but may miss if the SW idles immediately after
 * broadcast — acceptable trade for not requiring the chrome.alarms
 * permission, which would gate Chrome Web Store updates on user
 * re-consent. The drop warning is diagnostic UX; the tx outcome is
 * unchanged when the warning is missed.
 */

// Map hash → URL that successfully accepted the broadcast. Drop-check
// then queries that exact RPC instead of running getProvider() again,
// which could pick a *different* RPC that never saw the tx — leading to
// false-positive drop warnings (especially after a last-resort
// fallback succeeded). Cleared after the longest scheduled check
// (45s) by performDropCheck. Service-worker restart wipes this; in
// that case we fall back to getProvider() — best effort.
const dropCheckUrlByHash = new Map<string, string>();

const performDropCheck = async (hash: string, scheduledDelayMs: number) => {
  try {
    const successUrl = dropCheckUrlByHash.get(hash);
    let provider;
    if (successUrl) {
      // 4s transport timeout: drop-check is best-effort; we'd rather
      // miss a check than block the service worker on a slow RPC.
      provider = makeStaticProvider(successUrl, 0, { timeoutMs: 4000 });
    } else {
      // No bound URL (post-restart, or scheduled before this PR
      // landed). Fall back to whichever provider is current.
      provider = await getProvider();
    }
    const tx = await provider.getTransaction(hash);
    if (tx == null) {
      console.warn(
        `[DROP-CHECK] tx ${hash} not visible on RPC ~${scheduledDelayMs}ms after broadcast — likely underpriced and evicted from mempool. dApp polling will hang.`,
      );
      chrome.runtime
        .sendMessage({ action: 'tx_drop_warning', txHash: hash, delayMs: scheduledDelayMs })
        .catch(() => {});
    } else {
      console.log(
        `[DROP-CHECK] tx ${hash} visible on RPC at ~${scheduledDelayMs}ms (block=${tx.blockNumber ?? 'pending'})`,
      );
    }
  } catch (e) {
    console.warn('[DROP-CHECK] failed to query tx', hash, e);
  } finally {
    // Clean up after the *latest* scheduled check (45s ≥ 8s window).
    if (scheduledDelayMs >= 45_000) dropCheckUrlByHash.delete(hash);
  }
};

const scheduleDropCheck = (hash: string, delayMs: number, successUrl?: string) => {
  if (successUrl) dropCheckUrlByHash.set(hash, successUrl);
  setTimeout(() => performDropCheck(hash, delayMs), delayMs);
};

/**
 * Classify a broadcast error so the failover loop knows whether to try
 * the next RPC or stop and surface it.
 *
 *  - 'definitive'  → the tx itself is rejected. Trying another RPC will
 *                    only return the same answer. Stop and surface.
 *  - 'already-known' → the tx is already in mempool somewhere. Treat as
 *                    success; pull the hash from the bytes.
 *  - 'transient'   → rate limit / network / 5xx — retry next URL.
 */
type BroadcastErrorKind = 'definitive' | 'already-known' | 'transient';
const classifyBroadcastError = (msg: string): BroadcastErrorKind => {
  const m = msg.toLowerCase();
  // RPC says "we already have this hash" — tx is in mempool. Success.
  if (m.includes('already known') || m.includes('already in mempool') || m.includes('transaction already in pool'))
    return 'already-known';
  // Tx-level rejections — same outcome on any RPC.
  if (
    m.includes('insufficient funds') ||
    m.includes('nonce too low') ||
    m.includes('replacement transaction underpriced') ||
    m.includes('intrinsic gas too low') ||
    m.includes('gas required exceeds') ||
    m.includes('exceeds block gas limit')
  )
    return 'definitive';
  // Everything else (rate limit, 5xx, network, ethers SERVER_ERROR) is
  // worth re-trying against the next URL.
  return 'transient';
};

const mapDefinitiveError = (msg: string): ProviderRpcError => {
  const m = msg.toLowerCase();
  if (m.includes('insufficient funds')) {
    return createProviderRpcError(4000, 'Insufficient balance to complete this transaction.');
  }
  if (m.includes('nonce too low')) {
    return createProviderRpcError(4000, 'Transaction nonce conflict. Please try again.');
  }
  if (m.includes('replacement transaction underpriced')) {
    return createProviderRpcError(4000, 'Transaction fee too low. Try with a higher gas price.');
  }
  if (m.includes('gas required exceeds') || m.includes('exceeds block gas limit')) {
    return createProviderRpcError(4000, 'Transaction requires more gas than available.');
  }
  if (isRevertError({ message: msg })) {
    const reason = revertReason({ message: msg });
    return createProviderRpcError(
      4000,
      `The network refused this transaction: it would fail on-chain (execution reverted${reason ? `: ${reason}` : ''}). Nothing was sent.`,
      undefined,
      'reverted',
    );
  }
  return createProviderRpcError(4000, `Error broadcasting transaction: ${msg}`);
};

/**
 * Build the prioritized RPC candidate list for the active EVM provider.
 * Pioneer-discovered URLs always come first; hardcoded last-resort URLs
 * are appended (so a stale entry can never preempt a live Pioneer
 * node); duplicates are removed; URLs in the failedRpcs cooldown are
 * skipped (or all-cleared if every candidate is cooling).
 *
 * Shared by broadcastTransaction and withRpcFailover so both paths
 * obey the same priority + cooldown semantics.
 */
async function getCandidateRpcs(): Promise<{
  availableRpcs: string[];
  networkId: string;
  chainIdRaw: string | number;
}> {
  const currentProvider = await web3ProviderStorage.getWeb3Provider();
  if (!currentProvider) {
    throw createProviderRpcError(4900, 'Provider not configured');
  }

  const networkId: string =
    currentProvider.networkId ||
    (parseChainId(currentProvider.chainId) != null ? `eip155:${parseChainId(currentProvider.chainId)}` : '');

  const pioneerUrls: string[] = storedRpcList(currentProvider);
  const lastResort = networkId ? getLastResortRpcs(networkId) : [];

  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const u of [...pioneerUrls, ...lastResort]) {
    const t = (u || '').trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      candidates.push(t);
    }
  }
  if (candidates.length === 0) {
    throw createProviderRpcError(4900, 'No RPC URLs available');
  }

  const now = Date.now();
  for (const [url, failedAt] of failedRpcs) {
    if (now - failedAt >= RPC_RETRY_DELAY) failedRpcs.delete(url);
  }
  let availableRpcs = candidates.filter(url => {
    const failedAt = failedRpcs.get(url);
    return !(failedAt && now - failedAt < RPC_RETRY_DELAY);
  });
  if (availableRpcs.length === 0) {
    failedRpcs.clear();
    availableRpcs = candidates.slice();
  }

  return { availableRpcs, networkId, chainIdRaw: currentProvider.chainId ?? '' };
}

/**
 * Run a read-style RPC call across the failover candidate list. Used
 * for preflight calls (nonce, gas estimate, fee data) where any working
 * RPC will do. Definitive errors (revert, invalid params, ABI errors)
 * surface immediately — they'll fail the same way on every RPC.
 * Transient errors (rate-limit, 5xx, network) fall through to the next.
 *
 * Each attempt gets a fresh pinned-network provider with a per-HTTP
 * timeout via FetchRequest, so a hung URL doesn't stall the loop.
 */
async function withRpcFailover<T>(
  op: (provider: JsonRpcProvider, url: string) => Promise<T>,
  options?: { timeoutMs?: number; tag?: string },
): Promise<T> {
  const tag = (options?.tag ?? TAG) + ' | withRpcFailover | ';
  const { availableRpcs, networkId, chainIdRaw } = await getCandidateRpcs();
  const errors: { url: string; error: string }[] = [];
  let lastTransientError: any = null;
  const now = Date.now();
  for (const url of availableRpcs) {
    try {
      const provider = makeStaticProvider(url, networkId || chainIdRaw, {
        timeoutMs: options?.timeoutMs ?? 5000,
      });
      return await op(provider, url);
    } catch (e: any) {
      const errMsg = String(e?.message || e);
      if (!isTransientRpcError(errMsg)) {
        // Definitive (revert, invalid params, etc.) — won't help to
        // try another RPC. Surface to caller. Log the URL first: this
        // branch used to throw silently while the transient branch below
        // logged, so an RPC failure left no trace and got misdiagnosed.
        console.error(tag, `RPC ${url} definitive failure, aborting failover:`, errMsg);
        throw e;
      }
      console.warn(tag, `RPC ${url} transient failure, trying next:`, errMsg);
      errors.push({ url, error: errMsg });
      failedRpcs.set(url, now);
      lastTransientError = e;
    }
  }
  console.error(tag, 'All RPC endpoints failed:', errors);
  if (lastTransientError) throw lastTransientError;
  throw createProviderRpcError(
    4900,
    `All ${availableRpcs.length} RPC endpoints failed: ${errors[errors.length - 1]?.error || 'unknown'}`,
  );
}

const broadcastTransaction = async (signedTx: string, expectedFrom?: string) => {
  const tag = TAG + ' | broadcastTransaction | ';

  // ---- Pre-flight: decode + signer-recovery check (unchanged) ----
  // ethers' `Transaction.from(...)` parses the serialized RLP and
  // exposes `.from` as the ECDSA-recovered signer. If any of {chainId
  // encoding, type-2 envelope, v/r/s} is malformed by the signing
  // pipeline, the recovered address will be a deterministic-but-wrong
  // address — *not* the user's. Fail closed before broadcast: an RPC
  // that accepts the bytes against the wrong account is the worst
  // outcome (funds move from a wallet the user doesn't control). See
  // RETRO_uniswap_swap_dropped_tx.md and feedback_eip712_diagnosis.md.
  let parsedHash: string | null = null;
  let recoveredFrom: string | null = null;
  let signerMismatch = false;
  try {
    const parsed = Transaction.from(signedTx);
    parsedHash = parsed.hash ?? null;
    recoveredFrom = parsed.from ?? null;
    const expectedNorm = expectedFrom ? expectedFrom.toLowerCase() : null;
    const recoveredNorm = recoveredFrom ? recoveredFrom.toLowerCase() : null;
    const match = expectedNorm && recoveredNorm ? expectedNorm === recoveredNorm : null;
    console.log(
      `[DECODE] signed tx parsed:\n` +
        `  type=${parsed.type} chainId=${parsed.chainId} nonce=${parsed.nonce}\n` +
        `  to=${parsed.to} value=${parsed.value?.toString()} gasLimit=${parsed.gasLimit?.toString()}\n` +
        `  maxFeePerGas=${parsed.maxFeePerGas?.toString()} maxPriorityFeePerGas=${parsed.maxPriorityFeePerGas?.toString()} gasPrice=${parsed.gasPrice?.toString()}\n` +
        `  data=${parsed.data?.slice(0, 80)}${(parsed.data?.length ?? 0) > 80 ? '…' : ''}\n` +
        `  recoveredFrom=${recoveredFrom ?? '(no signature)'} expectedFrom=${expectedFrom ?? '(unknown)'} match=${match}\n` +
        `  hash=${parsed.hash} signature=${JSON.stringify(parsed.signature?.toJSON())}`,
    );
    signerMismatch = match === false;
  } catch (decodeErr) {
    console.warn(`[DECODE] failed to parse signed tx — bytes are likely malformed:`, decodeErr);
  }
  if (signerMismatch) {
    const msg = `Refusing to broadcast: recovered signer ${recoveredFrom} ≠ expected ${expectedFrom}. The signed bytes do not represent a tx from your account.`;
    console.error(`[DECODE] ❌ MALFORMED-HEX ${msg}`);
    throw createProviderRpcError(4000, msg);
  }

  // ---- Build candidate URL list (Pioneer + last-resort, dedup, cooldown) ----
  const { availableRpcs, networkId, chainIdRaw } = await getCandidateRpcs();
  const now = Date.now();

  // ---- Failover loop ----
  const errors: { url: string; error: string }[] = [];
  for (const url of availableRpcs) {
    try {
      console.log(`[HANDOFF] BEX → RPC (broadcast attempt) url=${url} signedTx=${signedTx}`);
      // 4s per HTTP attempt + no internal throttle retries: ensures a
      // 429/dead URL doesn't stall the failover loop. ethers' default
      // FetchRequest retries 429/5xx with exponential backoff for ~30s,
      // which is exactly the lag this loop is meant to eliminate.
      const provider = makeStaticProvider(url, networkId || chainIdRaw, { timeoutMs: 4000 });
      const txResponse = await provider.broadcastTransaction(signedTx);
      console.log(
        `[HANDOFF] RPC → BEX (broadcast success) hash=${txResponse?.hash} url=${url} from=${txResponse?.from} nonce=${txResponse?.nonce}`,
      );
      // Two-stage drop check: 8s catches "never landed in mempool" cases;
      // 45s catches "landed briefly then evicted". Fire-and-forget; do
      // not block the dApp response. Bind to the URL that ACCEPTED the
      // broadcast — querying a different RPC (e.g. the active provider)
      // can produce false-positive drop warnings if it never saw the tx.
      if (txResponse?.hash) {
        scheduleDropCheck(txResponse.hash, 8_000, url);
        scheduleDropCheck(txResponse.hash, 45_000, url);
        // Hand the txid to vault so its activity DB stays complete. This is the
        // EVM chokepoint for both eth_sendTransaction and eth_sendRawTransaction
        // (dApp/DeFi) — the txids that otherwise never reach vault. Best-effort.
        const evmNetworkId =
          networkId || (chainIdRaw ? `eip155:${parseInt(String(chainIdRaw), 16) || chainIdRaw}` : '');
        if (evmNetworkId) {
          void reportActivityToVault({
            txid: txResponse.hash,
            networkId: evmNetworkId,
            address: txResponse.from || expectedFrom,
            type: 'evm',
          });
        }
      }
      return txResponse.hash;
    } catch (e: any) {
      const errMsg = String(e?.message || e);
      const kind = classifyBroadcastError(errMsg);

      if (kind === 'definitive') {
        // Tx-level rejection. Other RPCs will say the same thing —
        // surface immediately rather than walking the whole list.
        console.error(tag, `Broadcast definitive error on ${url} — not failing over:`, errMsg);
        throw mapDefinitiveError(errMsg);
      }

      if (kind === 'already-known') {
        // Tx is in mempool somewhere. Use the locally-recovered hash and
        // treat as success. Drop-check binds to *this* URL since it's
        // the one that knows about the tx.
        if (parsedHash) {
          console.log(tag, `Broadcast on ${url} returned already-known; using parsed hash:`, parsedHash);
          scheduleDropCheck(parsedHash, 8_000, url);
          scheduleDropCheck(parsedHash, 45_000, url);
          return parsedHash;
        }
        // No parsed hash — fall through to next URL.
      }

      console.warn(tag, `RPC ${url} broadcast failed (${kind}), trying next:`, errMsg);
      errors.push({ url, error: errMsg });
      failedRpcs.set(url, now);
    }
  }

  // All candidates failed — surface the last error.
  console.error(tag, 'All RPC endpoints failed broadcast:', errors);
  const lastErr = errors[errors.length - 1]?.error || 'unknown error';
  if (lastErr.toLowerCase().includes('timeout')) {
    throw createProviderRpcError(4000, 'Network timeout. Please try again.');
  }
  throw createProviderRpcError(
    4900,
    `All ${availableRpcs.length} RPC endpoints failed broadcast. Last error: ${lastErr}`,
  );
};

/**
 * Apply the user's fee-warning choice if the side-panel banner attached one
 * to the approval event. 'dapp' = no override; 'suggested' = use the wallet's
 * bumped values; 'custom' = use the user-typed values. Reading from storage
 * (not param plumbing) so the side-panel UI can mutate the choice
 * asynchronously without changing handler signatures.
 */
type EvmTxRequest = {
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  [key: string]: unknown;
};

const applyFeeChoiceFromStorage = async (transaction: EvmTxRequest, id: string, tag: string) => {
  try {
    const storedEvent = await requestStorage.getEventById(id);
    const feeChoice: FeeChoice | undefined = storedEvent?.feeChoice;
    if (feeChoice && feeChoice.source !== 'dapp' && storedEvent?.feeWarning) {
      const w = storedEvent.feeWarning as FeeWarning;
      if (feeChoice.source === 'suggested') {
        transaction.maxFeePerGas = w.suggestedMaxFeePerGas;
        transaction.maxPriorityFeePerGas = w.suggestedMaxPriorityFeePerGas;
      } else if (feeChoice.source === 'custom') {
        if (feeChoice.customMaxFeePerGas) transaction.maxFeePerGas = feeChoice.customMaxFeePerGas;
        if (feeChoice.customMaxPriorityFeePerGas)
          transaction.maxPriorityFeePerGas = feeChoice.customMaxPriorityFeePerGas;
      }
      console.log(
        tag,
        `fee override applied (${feeChoice.source}): maxFee=${transaction.maxFeePerGas} priority=${transaction.maxPriorityFeePerGas}`,
      );
    }
  } catch (e) {
    console.warn(tag, 'failed to read feeChoice from storage:', e);
  }
};

const sendTransaction = async (params: any, KEEPKEY_WALLET: any, ADDRESS: string, id: string) => {
  const tag = ' | sendTransaction | ';
  try {
    console.log(tag, 'User accepted the request');
    console.log(tag, 'transaction:', params);
    const transaction = params[0];
    const currentProvider = await web3ProviderStorage.getWeb3Provider();
    if (!currentProvider) throw createProviderRpcError(4900, 'Provider not properly configured');
    // Re-check: the provider can change while the approval card is open.
    assertDappChainMatchesProvider(transaction.chainId, currentProvider);
    const chainId = currentProvider.chainId;

    transaction.chainId = chainId;
    transaction.from = ADDRESS;

    await applyFeeChoiceFromStorage(transaction, id, tag);

    const signedTx = await signTransaction(transaction, KEEPKEY_WALLET, id);
    console.log(tag, 'signedTx:', signedTx);

    const txHash = await broadcastTransaction(signedTx, transaction.from);
    console.log(tag, 'txHash:', txHash);

    const response = await requestStorage.getEventById(id);
    console.log(tag, 'response:', response);
    if (!response) throw Error('Failed to load event for broadcast!');

    response.txid = txHash;
    // Kept with the txid so a reopened panel can still link the explorer.
    response.explorerTxLink = currentProvider.explorerTxLink;
    await requestStorage.updateEventById(id, response);

    //push event
    chrome.runtime.sendMessage({
      action: 'transaction_complete',
      eventId: id,
      txHash: txHash,
      explorerTxLink: currentProvider.explorerTxLink,
      networkId: currentProvider.networkId,
    });

    return txHash;
  } catch (e) {
    console.error(e);
    // Pass ProviderRpcErrors through unchanged so the dApp sees the
    // precise reason (insufficient funds, nonce conflict, all RPCs
    // failed, etc.) instead of a generic "Error sending transaction"
    // that swallows our broadcastTransaction classifier output.
    if (e && typeof (e as { code?: unknown }).code === 'number') throw e;
    throw createProviderRpcError(4000, 'Error sending transaction', e);
  }
};
