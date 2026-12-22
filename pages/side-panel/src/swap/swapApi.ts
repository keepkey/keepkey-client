// Side-panel → background bridge for the native swap flow.
// The side panel can't fetch localhost:1646 directly, so every call goes through
// the background service worker (SWAP_REQUEST), which holds the paired vault
// bearer key. See chrome-extension/src/background/swapHandler.ts.
import type { SwapAsset, SwapQuote, SwapQuoteParams, ExecuteSwapParams, SwapResult, SwapHistoryRecord } from './types';

interface SwapResponse {
  ok: boolean;
  status: number;
  data?: any;
  error?: string;
  kind?: 'broadcast_unknown' | 'user_rejected' | 'insufficient_swap_balance';
}

export class SwapExecutionError extends Error {
  constructor(
    message: string,
    readonly kind?: SwapResponse['kind'],
  ) {
    super(message);
  }
}

function send(action: string, payload: Record<string, unknown> = {}): Promise<SwapResponse> {
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ type: 'SWAP_REQUEST', action, ...payload }, (resp: SwapResponse) => {
        const lastError = chrome.runtime.lastError;
        if (lastError || !resp) {
          resolve({
            ok: false,
            status: 0,
            error: lastError?.message || 'No response from background',
            kind: action === 'execute' ? 'broadcast_unknown' : undefined,
          });
        } else {
          resolve(resp);
        }
      });
    } catch (e: any) {
      resolve({ ok: false, status: 0, error: e?.message || String(e) });
    }
  });
}

export async function fetchSwapAssets(): Promise<SwapAsset[]> {
  const r = await send('assets');
  if (!r.ok) throw new Error(r.error || 'Failed to load swap assets');
  return (r.data as SwapAsset[]) || [];
}

export async function fetchSwapQuote(params: SwapQuoteParams, foreground = false): Promise<SwapQuote> {
  const r = await send('quote', { params, foreground });
  if (!r.ok) throw new Error(r.error || 'Failed to get quote');
  return r.data as SwapQuote;
}

export async function executeSwap(params: ExecuteSwapParams): Promise<SwapResult> {
  const r = await send('execute', { params });
  if (!r.ok) throw new SwapExecutionError(r.error || 'Swap failed', r.kind);
  if (typeof r.data?.txid !== 'string' || !r.data.txid.trim()) {
    throw new SwapExecutionError('Desktop did not confirm submission.', 'broadcast_unknown');
  }
  return r.data as SwapResult;
}

const statusReads = new Map<string, Promise<SwapHistoryRecord | null>>();
export function fetchSwapStatus(txid: string, rescan = false): Promise<SwapHistoryRecord | null> {
  const running = statusReads.get(txid);
  if (running) return running;
  const request = (async () => {
    try {
      const r = await send('status', { txid, rescan });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(r.error || 'Could not refresh swap status.');
      return r.data as SwapHistoryRecord;
    } finally {
      statusReads.delete(txid);
    }
  })();
  statusReads.set(txid, request);
  return request;
}

export interface SwapHistoryQuery {
  status?: string;
  limit?: number;
  offset?: number;
}

/** An unavailable history cannot establish that no swap was submitted. */
export async function fetchSwapHistory(params: SwapHistoryQuery = {}): Promise<SwapHistoryRecord[]> {
  const r = await send('history', { params });
  if (!r.ok || !Array.isArray(r.data?.entries)) throw new Error(r.error || 'Could not load swap history.');
  return r.data.entries as SwapHistoryRecord[];
}
