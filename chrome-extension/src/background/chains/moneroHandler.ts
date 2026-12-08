import { requestStorage } from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import * as wallet from '../wallet';
import { createProviderRpcError } from '../utils';
import { SIGNING_TIMEOUT_MS } from '../../signingTimeouts';

// Monero (XMR) through KeepKey Desktop's own Monero wallet. Sign or nothing:
// Desktop answers 501 on every /monero/ route unless XMR is on and the KeepKey
// can sign it, and that refusal reaches the page as-is. There is no xpub for
// Monero, so it is never part of the pubkey paths or the portfolio.
const VAULT_URL = 'http://localhost:1646';
export const MONERO_NETWORK_ID = 'monero:418015bb9ae982a1975da7d79277c270';
const MONERO_CAIP = `${MONERO_NETWORK_ID}/slip44:128`;

/** Atomic units (1 XMR = 1e12) as XMR, all digits kept, trailing zeros dropped. */
export function formatXmr(atomic: string): string {
  const value = BigInt(atomic);
  const fraction = (value % 1_000_000_000_000n).toString().padStart(12, '0').replace(/0+$/, '');
  return `${value / 1_000_000_000_000n}${fraction ? `.${fraction}` : ''} XMR`;
}

/** A typed XMR amount as atomic units; undefined when it is not a plain positive number. */
export function toAtomic(xmr: unknown): string | undefined {
  const match = /^(\d*)(?:\.(\d{0,12}))?$/.exec(String(xmr ?? '').trim());
  if (!match || !(match[1] || match[2])) return undefined;
  const atomic = BigInt(match[1] || '0') * 1_000_000_000_000n + BigInt((match[2] || '').padEnd(12, '0'));
  return atomic > 0n ? atomic.toString() : undefined;
}

/** A Desktop /monero/ route; its refusals keep Desktop's own message. */
export async function desktop<T = any>(path: string, body?: unknown): Promise<T> {
  const apiKey = wallet.getSdk()?.getClient?.()?.getApiKey?.();
  if (!apiKey) throw createProviderRpcError(4100, 'KeepKey Desktop is not paired with this extension');
  let response: Response;
  try {
    response = await fetch(`${VAULT_URL}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(SIGNING_TIMEOUT_MS),
    });
  } catch {
    throw createProviderRpcError(4900, 'KeepKey Desktop is not reachable');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error || `KeepKey Desktop error (${response.status})`;
    throw createProviderRpcError(response.status === 501 ? 4200 : response.status === 403 ? 4001 : -32603, message);
  }
  return data;
}

/**
 * The wallet UI's Monero rows, or null when Desktop does not offer Monero (off, unsupported
 * firmware, unreachable): sign or nothing. A balance appears only once Desktop knows one.
 */
export async function getMoneroUiRows() {
  let status: any;
  try {
    status = await desktop('/monero/status');
  } catch {
    return null;
  }
  const atomic = status.syncState === 'not-connected' ? status.cachedBalance?.balanceAtomic : status.balanceAtomic;
  const known = typeof atomic === 'string' && (status.syncState !== 'not-connected' || !!status.cachedBalance);
  const base = { networkId: MONERO_NETWORK_ID, caip: MONERO_CAIP, symbol: 'XMR' };
  return {
    pubkey: {
      networks: [MONERO_NETWORK_ID],
      address: status.address || '',
      pubkey: status.address || '',
      note: 'Monero account',
      symbol: 'XMR',
    },
    balance: {
      ...base,
      balance: known ? formatXmr(atomic).replace(' XMR', '') : '0',
      isNative: true,
      pinned: true,
      priceUnavailable: true,
      valueUsd: '0',
      ...(known ? {} : { statusText: 'Connect Monero in KeepKey Desktop' }),
    },
  };
}

/** The receive address, read from the device through Desktop when the status has none yet. */
export async function getMoneroAddress(): Promise<string> {
  return (await desktop<{ address: string }>('/monero/address', { minor: 0 })).address;
}

export const handleMoneroRequest = async (
  method: string,
  params: any[],
  requestInfo: any,
  _ADDRESS: string,
  _KEEPKEY_WALLET: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  if (method === 'request_accounts') {
    const { address } = await desktop<{ address: string }>('/monero/address', { minor: 0 });
    return [address];
  }
  if (method === 'get_status') return desktop('/monero/status');
  if (method === 'transfer') {
    // { address, amountAtomic } or { address, max: true }: Desktop builds and prices it, the user
    // approves that review here, then again in Desktop, then on the device.
    const sent = params?.[0] ?? {};
    // The extension's own Send form passes { recipient, amount: { amount }, isMax }.
    const address = sent.address ?? sent.recipient;
    const max = sent.max ?? sent.isMax;
    const amountAtomic = sent.amountAtomic ?? (max ? undefined : toAtomic(sent.amount?.amount));
    if (typeof address !== 'string' || (max === true ? amountAtomic !== undefined : typeof amountAtomic !== 'string')) {
      throw createProviderRpcError(-32602, 'transfer needs { address, amountAtomic } or { address, max: true }');
    }
    const review = await desktop<any>(
      '/monero/prepare-send',
      max === true ? { address, max: true } : { address, amountAtomic },
    );
    requestInfo.id = uuidv4();
    chrome.runtime.sendMessage({ action: 'TRANSACTION_CONTEXT_UPDATED', id: requestInfo.id });
    const event = {
      id: requestInfo.id,
      networkId: MONERO_NETWORK_ID,
      href: requestInfo.href,
      language: requestInfo.language,
      platform: requestInfo.platform,
      referrer: requestInfo.referrer,
      requestTime: requestInfo.requestTime,
      scriptSource: requestInfo.scriptSource,
      siteUrl: requestInfo.siteUrl,
      userAgent: requestInfo.userAgent,
      injectScriptVersion: requestInfo.version,
      chain: 'monero',
      requestInfo,
      // Rendered row by row on the approval card (the same rows the device will show).
      unsignedTx: {
        kind: 'monero',
        caip: MONERO_CAIP,
        prepareId: review.prepareId,
        operations: [
          { op: 'To', summary: review.recipient },
          { op: 'Amount', summary: formatXmr(review.amountAtomic) },
          { op: 'Network fee', summary: formatXmr(review.feeAtomic) },
          { op: 'Total', summary: formatXmr(review.totalAtomic) },
        ],
      },
      review,
      type: 'transfer',
      request: params,
      status: 'request',
      timestamp: new Date().toISOString(),
    };
    // @ts-expect-error event shape is wider than the stored type
    if (!(await requestStorage.addEvent(event))) throw Error('Failed to create event!');

    const result = await requireApproval(MONERO_NETWORK_ID, requestInfo, 'monero', method, params[0]);
    if (!result?.success) throw createProviderRpcError(4200, 'User denied transaction');
    const response = await requestStorage.getEventById(requestInfo.id);
    if (!response) throw Error('Failed to load event for signing!');

    const { txid } = await desktop<{ txid: string }>('/monero/send', { prepareId: review.prepareId });
    response.txid = txid;
    await requestStorage.updateEventById(requestInfo.id, response);
    chrome.runtime.sendMessage({
      action: 'transaction_complete',
      eventId: requestInfo.id,
      txHash: txid,
      explorerTxLink: 'https://xmrchain.net/tx/',
      networkId: MONERO_NETWORK_ID,
    });
    return txid;
  }
  throw createProviderRpcError(4200, `Method ${method} not supported for monero`);
};
