import { requestStorage } from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import { Chain, ChainToNetworkId, shortListSymbolToCaip } from '../chainConfig';
import * as wallet from '../wallet';
import { utxoAccountFromPubkeyRow } from '../utxoDerive';
import { createProviderRpcError } from '../utils';
import { broadcastViaPioneer } from '../fetchUtils';
import { buildViaDesktop } from './buildViaDesktop';
import { handleUtxoPassthrough } from './utxoPassthrough';
import { handleZcashShielded, SHIELDED_METHODS } from './zcashShielded';

// Zcash transparent (t1) accounts. Sends are Nu7 transparent plans: KeepKey Desktop builds them and its
// validated signer checks every input, change path and the firmware before the device signs.
export const handleZcashRequest = async (
  method: string,
  params: any[],
  requestInfo: any,
  _ADDRESS: string,
  _KEEPKEY_WALLET: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  const networkId = ChainToNetworkId[Chain.Zcash];
  if (SHIELDED_METHODS.includes(method)) return handleZcashShielded(method, params, requestInfo, requireApproval);
  if (method === 'request_accounts') {
    return [
      wallet
        .getPubkeys(networkId)
        .map((row: any) => utxoAccountFromPubkeyRow(row, networkId))
        .filter(Boolean),
    ];
  }
  if (method === 'transfer') {
    // The extension's own Send: Desktop builds, the user approves exactly that build, the device signs.
    const caip = shortListSymbolToCaip['ZEC'];
    requestInfo.id = uuidv4();
    chrome.runtime.sendMessage({ action: 'TRANSACTION_CONTEXT_UPDATED', id: requestInfo.id });
    const build = await buildViaDesktop(wallet.getSdk(), caip, params[0], 'Zcash');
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
      chain: 'zcash',
      requestInfo,
      unsignedTx: build.signBody,
      summary: build.summary,
      type: 'transfer',
      request: params,
      status: 'request',
      timestamp: new Date().toISOString(),
    };
    // @ts-expect-error event shape is wider than the stored type
    if (!(await requestStorage.addEvent(event))) throw Error('Failed to create event!');

    const result = await requireApproval(networkId, requestInfo, 'zcash', method, params[0]);
    if (!result?.success) throw createProviderRpcError(4200, 'User denied transaction');
    const response = await requestStorage.getEventById(requestInfo.id);
    if (!response) throw Error('Failed to load event for signing!');

    const signedTx = await wallet.signViaVault(build.signRoute, build.signBody);
    response.signedTx = signedTx;
    await requestStorage.updateEventById(requestInfo.id, response);
    const txHash: any = await broadcastViaPioneer(caip, signedTx.serializedTx || signedTx);
    response.txid = txHash;
    await requestStorage.updateEventById(requestInfo.id, response);
    chrome.runtime.sendMessage({
      action: 'transaction_complete',
      eventId: requestInfo.id,
      txHash,
      explorerTxLink: 'https://blockchair.com/zcash/transaction/',
    });
    return txHash;
  }
  return handleUtxoPassthrough('zcash', method, params, requestInfo, requireApproval);
};
