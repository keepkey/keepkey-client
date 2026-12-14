/**
 * Shielded Zcash for apps: KeepKey Desktop holds the viewing key, builds the proofs and signs on the
 * device. This only asks the user and passes the request on. Amounts are integer zatoshis.
 */
import { requestStorage } from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import { createProviderRpcError } from '../utils';
import { desktop } from './moneroHandler';

const NETWORK_ID = 'bip122:00040fe8ec8471911baa1db1266ea15d';

// Sites the user has let see shielded data, until the service worker restarts.
const allowedSites = new Set<string>();

const zec = (zat: number) => `${(zat / 1e8).toFixed(8)} ZEC`;

export const SHIELDED_METHODS = [
  'shielded_balance',
  'shielded_scan',
  'shielded_address',
  'shielded_send',
  'shield',
  'unshield',
];

export const handleZcashShielded = async (
  method: string,
  params: any[],
  requestInfo: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  const ask = async (operations: { op: string; summary: string }[]) => {
    requestInfo.id = uuidv4();
    chrome.runtime.sendMessage({ action: 'TRANSACTION_CONTEXT_UPDATED', id: requestInfo.id });
    const event = {
      id: requestInfo.id,
      networkId: NETWORK_ID,
      chain: 'zcash-shielded',
      siteUrl: requestInfo.siteUrl,
      requestInfo,
      unsignedTx: { kind: 'zcash-shielded', operations },
      type: method,
      request: params,
      status: 'request',
      timestamp: new Date().toISOString(),
    };
    // @ts-expect-error event shape is wider than the stored type
    if (!(await requestStorage.addEvent(event))) throw Error('Failed to create event!');
    const result = await requireApproval(NETWORK_ID, requestInfo, 'zcash-shielded', method, params?.[0]);
    if (!result?.success) throw createProviderRpcError(4001, 'User denied the request');
  };

  if (method === 'shielded_balance' || method === 'shielded_scan' || method === 'shielded_address') {
    const site = requestInfo.siteUrl || '';
    if (!allowedSites.has(site)) {
      await ask([{ op: 'Allow', summary: `${site} to see your shielded Zcash balance and address` }]);
      allowedSites.add(site);
    }
    if (method === 'shielded_balance') return desktop('/api/zcash/shielded/balance');
    if (method === 'shielded_scan') return desktop('/api/zcash/shielded/scan', {});
    // Shown on the device, so the user can check the address they hand out.
    return (await desktop<{ address: string }>('/api/zcash/shielded/display-address', {})).address;
  }

  const { recipient, amount, memo } = params?.[0] ?? {};
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw createProviderRpcError(-32602, `${method} needs amount as a positive integer of zatoshis`);
  }
  if (method !== 'shield' && typeof recipient !== 'string') {
    throw createProviderRpcError(-32602, `${method} needs a recipient`);
  }
  const body =
    method === 'shield' ? { amount } : method === 'unshield' ? { recipient, amount } : { recipient, amount, memo };
  const path = method === 'shield' ? 'shield' : method === 'unshield' ? 'deshield' : 'send';
  await ask([
    {
      op: 'Action',
      summary:
        { shield: 'Shield (public to private)', unshield: 'Unshield (private to public)' }[method] ?? 'Private send',
    },
    { op: 'To', summary: method === 'shield' ? 'Your own shielded address' : recipient },
    { op: 'Amount', summary: zec(amount) },
    ...(memo && method === 'shielded_send' ? [{ op: 'Memo', summary: String(memo) }] : []),
  ]);
  return desktop(`/api/zcash/shielded/${path}`, body);
};
