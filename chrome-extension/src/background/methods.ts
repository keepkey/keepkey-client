import { withServiceWorkerKeepAlive } from './keepAlive';
import { requestStorage } from '@extension/storage';
import { AccountTxError } from './accountTxConfirmation';
import { caipToNetworkId, shortListNameToCaip } from './chainConfig';

//@ts-ignore
import { v4 as uuidv4 } from 'uuid';
import { handleEthereumRequest } from './chains/ethereumHandler';
import { handleThorchainRequest } from './chains/thorchainHandler';
import { handleBitcoinRequest } from './chains/bitcoinHandler';
import { handleBitcoinCashRequest } from './chains/bitcoinCashHandler';
import { handleDogecoinRequest } from './chains/dogecoinHandler';
import { handleLitecoinRequest } from './chains/litecoinHandler';
import { handleZcashRequest } from './chains/zcashHandler';
import { handleMoneroRequest } from './chains/moneroHandler';
import { handleDashRequest } from './chains/dashHandler';
import { handleCosmosRequest } from './chains/cosmosHandler';
import { handleOsmosisRequest } from './chains/osmosisHandler';
import { handleMayaRequest } from './chains/mayaHandler';
import { handleRippleRequest } from './chains/rippleHandler';
import { handleSolanaRequest } from './chains/solanaHandler';
import { handleTronRequest } from './chains/tronHandler';
import { handleTonRequest } from './chains/tonHandler';
import { handleHiveRequest } from './chains/hiveHandler';
import type { ProviderRpcError } from './utils';
import { createProviderRpcError, formatUserError } from './utils';
import { assertSendableAsset } from './assertSendableAsset';
import { openSidePanel, setApprovalBadge } from './popup';
import { waitForApprovalDecision } from './approvalWait';
import { getPendingRequests, recordProviderCall, recordSite, registerPending, settlePending } from './providerLog';
import { createInflightRequests, requestKey, shouldDedupe } from './inflightRequests';
import { failedEventPatch } from '@extension/shared';

// Identical in-flight approval requests share one card (KEEPKEY-192).
const inflightRequests = createInflightRequests((...a) => console.warn(' | METHODS | ', ...a));
// A device swap can happen before the card exists, or after a decision while
// it is being persisted. Never take a session identifier from a page.
let approvalGeneration = 0;
const walletChanged = () => createProviderRpcError(4100, 'KeepKey wallet changed. Reconnect and review again.');
// Discard late account and sign-only replies. Once a send is submitted, its
// receipt must still reach the caller so a reconnect never prompts a retry.
const walletBoundReplies = new Set([
  'eth_accounts',
  'eth_requestAccounts',
  'request_accounts',
  'wallet_getPermissions',
  'wallet_requestPermissions',
  'personal_sign',
  'eth_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
  'eth_signTransaction',
  'solana_connect',
  'solana_getPublicKey',
  'solana_getAccounts',
  'solana_signMessage',
  'solana_signOffchainMessage',
  'solana_signTransaction',
]);

const TAG = ' | METHODS | ';

// Approval requests are dApp-triggered, which means we're NOT inside a user
// gesture. `chrome.sidePanel.open()` requires a recent user gesture, so the
// call below may be ignored. The fallback path is the action badge plus
// `setPanelBehavior({openPanelOnActionClick: true})` wired in index.ts —
// the user clicks the extension icon (a real user gesture), the sidebar
// opens, and its `requestStorage` subscription picks up the pending event.
//
// Hard timeout on the promise so nothing hangs forever if the user
// ignores the request. The sidebar retains the event through Vault signing.

/*
  "requestInfo": {
    "chain": "ethereum",
    "href": "http://localhost:5173/",
    "id": 1,
    "language": "en-US",
    "method": "personal_sign",
    "params": [
      "Hello, World!",
      null
    ],
    "platform": "MacIntel",
    "referrer": "",
    "requestTime": "2024-09-19T20:33:37.020Z",
    "scriptSource": "KeepKey Extension",
    "siteUrl": "http://localhost:5173/",
    "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "version": "1.0.7"
  },


 */

const waitForWalletApproval = async function (
  networkId: string,
  requestInfo: any,
  chain?: any,
  method?: string,
  params?: any,
  deadline?: number,
  review?: { signal: AbortSignal; onShown: () => void },
): Promise<any> {
  const tag = TAG + ' | requireApproval | ';
  const generation = approvalGeneration;
  // Set once the bridge's approval mirror has an entry; settled on every exit
  // path (approve/reject, timeout, throw).
  let pendingKey: string | null = null;
  try {
    console.log(tag, 'networkId:', networkId);

    //if chain is ethereum, use current context for networkId

    //chain to networkId
    // const networkId = caipToNetworkId(shortListNameToCaip[chain]);
    // if (!networkId) throw Error('unhandled chain ' + chain);
    // console.log(tag, 'NetworkId:', networkId);

    //if evm set from address

    //if token transfer, set assetContext to token

    //set assetContext

    // const event = {
    //   id: requestInfo.id || uuidv4(),
    //   networkId,
    //   chain,
    //   href: requestInfo.href,
    //   language: requestInfo.language,
    //   platform: requestInfo.platform,
    //   referrer: requestInfo.referrer,
    //   requestTime: requestInfo.requestTime,
    //   scriptSource: requestInfo.scriptSource,
    //   siteUrl: requestInfo.siteUrl,
    //   userAgent: requestInfo.userAgent,
    //   injectScriptVersion: requestInfo.version,
    //   requestInfo,
    //   unsignedTx: requestInfo.transaction,
    //   type: method,
    //   request: params,
    //   status: 'request',
    //   timestamp: new Date().toISOString(),
    // };
    // console.log(tag, 'Requesting approval for event:', event);
    // //@ts-expect-error
    // const eventSaved = await requestStorage.addEvent(event);
    // if (eventSaved) {
    //   chrome.runtime.sendMessage({
    //     action: 'TRANSACTION_CONTEXT_UPDATED',
    //     id: event.id,
    //   });
    //   console.log(tag, 'Event saved:', event);
    // } else {
    //   throw new Error('Event not saved');
    // }

    // Mirror the in-memory approval queue for the MCP agent bridge
    // (bex_pending_requests). Settled again on resolve/timeout below.
    pendingKey = registerPending({
      id: requestInfo.id,
      method: method || requestInfo.method,
      params: params ?? requestInfo.params,
      origin: requestInfo.siteUrl || requestInfo.href || '',
      chain,
      requestedAt: Date.now(),
    });

    setApprovalBadge(true);

    // Register before opening the panel so immediate UI or agent decisions are observed.
    const approval = waitForApprovalDecision(requestInfo.id, {
      deadline,
      signal: review?.signal,
      onShown: review?.onShown,
      log: (...args) => console.log(tag, ...args),
      onReady: decide => {
        if (pendingKey) agentDecisions.set(pendingKey, decide);
      },
      onSettle: () => {
        if (pendingKey) agentDecisions.delete(pendingKey);
        settlePending(pendingKey);
        setApprovalBadge(getPendingRequests().length > 0);
      },
    });

    if (review) void openSidePanel(requestInfo);
    else await openSidePanel(requestInfo);
    const decision = await approval;
    // Persist the decision: a reopened/reloaded side panel must show this
    // request as in progress, never as a fresh card to approve again.
    if (generation === approvalGeneration && decision?.success && requestInfo?.id) {
      await requestStorage
        .updateEventById(requestInfo.id, { status: 'approved', approvedAt: new Date().toISOString() } as any)
        .catch(e => console.warn(tag, 'could not persist approval', e));
    }
    return decision;
  } catch (e) {
    console.error(tag, e);
    if (pendingKey) agentDecisions.delete(pendingKey);
    settlePending(pendingKey);
    setApprovalBadge(getPendingRequests().length > 0);
    return { success: false }; // Return failure in case of error
  }
};

// Pending approvals the agent can decide (bex_approve / bex_reject), keyed by
// the providerLog pending key — dApp request ids are per-page counters and
// collide across tabs, so they can't be the handle.
const agentDecisions = new Map<string, (accept: boolean) => void>();

export function cancelWalletApprovals() {
  ++approvalGeneration;
  for (const decide of [...agentDecisions.values()]) decide(false);
}

export function decidePendingApproval(key: string, accept: boolean): boolean {
  const decide = agentDecisions.get(key);
  if (!decide) return false;
  decide(accept);
  return true;
}

// Thin observability wrapper: every provider call (page- or agent-originated)
// lands in the providerLog ring buffer with its result or error CODE — the
// data bex_logs serves (EPIC_mcp_agent_bridge.md, bug #1).
export const handleWalletRequest = async (
  requestInfo: any,
  chain: string,
  method: string,
  params: any[],
  __KEEPKEY_WALLET: any,
  getActiveAddress: () => string,
  fromSidePanel = false,
): Promise<any> => {
  const startedAt = Date.now();
  const origin = requestInfo?.siteUrl || requestInfo?.href || '';
  const generation = approvalGeneration;
  recordSite(origin, chain);
  try {
    const route = () =>
      withServiceWorkerKeepAlive(() =>
        routeWalletRequest(
          requestInfo,
          chain,
          method,
          params,
          __KEEPKEY_WALLET,
          getActiveAddress,
          fromSidePanel,
          generation,
        ),
      );
    // Key computed before routing: handlers fill nonce/gas into params.
    const result = shouldDedupe(method)
      ? await inflightRequests.run(
          generation +
            ':' +
            requestKey(
              fromSidePanel ? chrome.runtime.getURL('side-panel/index.html') : requestInfo?.origin || origin,
              chain,
              method,
              params,
            ),
          route,
        )
      : await route();
    if (generation !== approvalGeneration && walletBoundReplies.has(method)) throw walletChanged();
    recordProviderCall({ ts: Date.now(), origin, chain, method, params, result, durationMs: Date.now() - startedAt });
    return result;
  } catch (error: any) {
    recordProviderCall({
      ts: Date.now(),
      origin,
      chain,
      method,
      params,
      errorCode: error?.code,
      errorMessage: error?.message || String(error),
      durationMs: Date.now() - startedAt,
    });
    throw error;
  }
};

const routeWalletRequest = async (
  requestInfo: any,
  chain: string,
  method: string,
  params: any[],
  __KEEPKEY_WALLET: any,
  getActiveAddress: () => string,
  fromSidePanel: boolean,
  generation: number,
): Promise<any> => {
  const currentAddress = () => {
    if (generation !== approvalGeneration) throw walletChanged();
    return getActiveAddress();
  };
  const ADDRESS = currentAddress();
  const requireApproval = async (...args: Parameters<typeof waitForWalletApproval>) => {
    const decision = generation === approvalGeneration ? await waitForWalletApproval(...args) : undefined;
    if (generation !== approvalGeneration) {
      // The handler may have saved this event after the switch cleanup ran.
      // No signing or submission can have started for this approval yet.
      const eventId = args[1]?.id;
      if (eventId) await requestStorage.removeEventById(eventId).catch(() => {});
      throw walletChanged();
    }
    return decision;
  };
  const tag = ' | handleWalletRequest | ';
  try {
    console.log(tag, 'id:', requestInfo.id);
    console.log(tag, 'chain:', chain);
    console.log(tag, 'method:', method);
    if (!chain) throw Error('Chain not provided!');
    if (!requestInfo) throw Error('Cannot validate request! Refusing to proceed.');
    // A page's counter may repeat across tabs and wallet changes. The content
    // bridge correlates responses separately. Use a private id for card cleanup.
    if (shouldDedupe(method)) requestInfo.id = uuidv4();
    if (method === 'transfer') assertSendableAsset(chain, params?.[0]?.caip);

    switch (chain) {
      case 'ethereum': {
        return await handleEthereumRequest(
          method,
          params,
          requestInfo,
          ADDRESS,
          __KEEPKEY_WALLET,
          requireApproval,
          currentAddress,
        );
        break;
      }
      case 'bitcoin': {
        return await handleBitcoinRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'bitcoincash': {
        return await handleBitcoinCashRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'dogecoin': {
        console.log(tag, 'checkpoint handle doge');
        return await handleDogecoinRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'litecoin': {
        console.log(tag, 'checkpoint handle litecoin');
        return await handleLitecoinRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'zcash': {
        return await handleZcashRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
      }
      case 'monero': {
        return await handleMoneroRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
      }
      case 'dash': {
        return await handleDashRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'thorchain': {
        return await handleThorchainRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'osmosis': {
        return await handleOsmosisRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'cosmos': {
        return await handleCosmosRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'ripple': {
        return await handleRippleRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'mayachain': {
        return await handleMayaRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'solana': {
        return await handleSolanaRequest(
          method,
          params,
          requestInfo,
          ADDRESS,
          __KEEPKEY_WALLET,
          requireApproval,
          fromSidePanel,
        );
        break;
      }
      case 'tron':
      case 'trx': {
        return await handleTronRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'ton': {
        return await handleTonRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      case 'hive': {
        return await handleHiveRequest(method, params, requestInfo, ADDRESS, __KEEPKEY_WALLET, requireApproval);
        break;
      }
      default: {
        console.log(tag, `Chain ${chain} not supported`);
        throw createProviderRpcError(4200, `Chain ${chain} not supported`);
      }
    }
  } catch (error) {
    if (chain !== 'solana') console.error(tag, `Error processing method ${method}:`, error);

    // Extract error message - prefer structured error message over JSON stringification
    let errorMessage: string;
    if ((error as ProviderRpcError).message) {
      errorMessage = (error as ProviderRpcError).message;
    } else if (error instanceof Error) {
      errorMessage = error.message;
    } else {
      errorMessage = JSON.stringify(error);
    }

    // Legacy fallback for any errors that slip through chain handlers
    if (errorMessage.indexOf('unrecognized address') >= 0) {
      errorMessage = 'Please restart KeepKey Desktop, invalid state';
    }

    // Translate "No device connected" SdkError into user-facing message
    errorMessage = await formatUserError({ message: errorMessage });

    //push error to the popup
    // Forward `kind` so the side panel can render category-specific UI
    // (e.g. friendly retry card for timeouts) without regex-matching
    // the message.
    const kind = (error as ProviderRpcError).kind;
    if (!(error instanceof AccountTxError) && requestInfo?.id) {
      // An approved request that failed (revert, RPC refusal, device error)
      // stays as a failed card with its reason — it must not reopen as a
      // fresh approval after a panel reload. Rejected/never-approved events
      // are left alone (the reject path removes them).
      const ev: any = await requestStorage.getEventById(requestInfo.id).catch(() => null);
      const patch = failedEventPatch(ev, errorMessage, kind);
      if (patch) await requestStorage.updateEventById(requestInfo.id, patch as any).catch(() => {});
    }
    if (error instanceof AccountTxError && requestInfo?.id) {
      // Preserve the submitted hash and outcome across worker/panel restarts.
      // A stored signed send must never reopen as a fresh approval.
      await requestStorage
        .updateEventById(requestInfo.id, {
          txid: error.txid,
          status: error.kind === 'broadcast_unknown' ? 'confirmation_unknown' : 'failed',
          error: errorMessage,
          errorKind: error.kind,
        })
        .catch(e => console.error(tag, 'Could not persist transaction outcome', e));
    }
    chrome.runtime.sendMessage({
      action: 'transaction_error',
      eventId: requestInfo?.id,
      error: errorMessage,
      kind,
      ...(kind === 'user_rejected' ? { code: (error as ProviderRpcError).code } : {}),
    });

    if ((error as ProviderRpcError).code && (error as ProviderRpcError).message) {
      throw error;
    } else {
      throw createProviderRpcError(4000, `Unexpected error processing method ${method}`, error);
    }
  }
};
