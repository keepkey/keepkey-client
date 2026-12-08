/**
 * UTXO methods for apps that hold the account xpub and build their own transactions (ShapeShift's hdwallet):
 * request_pubkeys, get_address and pass-through sign_transaction. Same for every UTXO coin.
 */
import { requestStorage } from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import { Chain, ChainToNetworkId } from '../chainConfig';
import * as wallet from '../wallet';
import { deriveReceiveChildPubkey, deriveUtxoAddress, hash160, normalizePubkeyRows } from '../utxoDerive';
import { createProviderRpcError } from '../utils';

// Provider chain → extension chain key and firmware coin name.
const UTXO_COINS = {
  bitcoin: { chain: Chain.Bitcoin, coin: 'Bitcoin' },
  litecoin: { chain: Chain.Litecoin, coin: 'Litecoin' },
  dogecoin: { chain: Chain.Dogecoin, coin: 'Dogecoin' },
  dash: { chain: Chain.Dash, coin: 'Dash' },
  bitcoincash: { chain: Chain.BitcoinCash, coin: 'BitcoinCash' },
  zcash: { chain: Chain.Zcash, coin: 'Zcash' },
} as const;

export type UtxoProviderChain = keyof typeof UTXO_COINS;

const toHex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/**
 * Zcash signs only as a Nu7 transparent plan (KeepKey Desktop's validated signer; it rechecks every input
 * script and change path against a fresh device xpub). Each input's P2PKH script comes from the cached
 * account key; the plan constants match Desktop's shared/zcash-nu7.ts.
 */
function zcashNu7Plan(tx: any, networkId: string) {
  const rows = normalizePubkeyRows(wallet.getPubkeys(networkId));
  const scriptFor = (path: number[]) => {
    const row = rows.find(
      (r: any) =>
        r.pubkey &&
        r.script_type === 'p2pkh' &&
        [0, 1, 2].every(i => (r.address_n ?? r.addressNList)?.[i] === path?.[i]),
    );
    if (!row || path?.length !== 5)
      throw createProviderRpcError(4100, 'No Zcash account at that input path in KeepKey');
    return `76a914${toHex(hash160(deriveReceiveChildPubkey(row.pubkey, path[3], path[4])))}88ac`;
  };
  return {
    coin: 'Zcash',
    zcashTransparent: true,
    version: 6,
    versionGroupId: 0xd884b698,
    branchId: 0x77190ad9,
    locktime: 0,
    expiry: 0,
    inputs: tx.inputs.map((i: any) => ({
      addressNList: i.addressNList,
      scriptType: 'p2pkh',
      txid: i.txid,
      vout: i.vout,
      amount: String(i.amount),
      scriptPubkey: scriptFor(i.addressNList),
    })),
    outputs: tx.outputs.map((o: any) =>
      o.isChange || o.addressType === 'change'
        ? {
            addressNList: o.addressNList,
            scriptType: 'p2pkh',
            addressType: 'change',
            isChange: true,
            amount: String(o.amount),
          }
        : { address: o.address, addressType: 'spend', amount: String(o.amount) },
    ),
  };
}

export const handleUtxoPassthrough = async (
  providerChain: UtxoProviderChain,
  method: string,
  params: any[],
  requestInfo: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  const { chain, coin } = UTXO_COINS[providerChain];
  const networkId = ChainToNetworkId[chain];

  switch (method) {
    case 'request_pubkeys':
      return wallet.getPubkeys(networkId);

    case 'get_address': {
      // Address at any account path (m/purpose'/coin'/account'/change/index), derived from the cached account
      // key, so it works while the KeepKey is locked.
      const { addressNList, scriptType } = params?.[0] ?? {};
      if (!Array.isArray(addressNList) || addressNList.length !== 5) {
        throw createProviderRpcError(4000, 'get_address needs a 5-level addressNList');
      }
      const row = normalizePubkeyRows(wallet.getPubkeys(networkId)).find(
        (r: any) =>
          r.pubkey &&
          r.script_type === scriptType &&
          [0, 1, 2].every(i => (r.address_n ?? r.addressNList)?.[i] === addressNList[i]),
      );
      if (!row) throw createProviderRpcError(4100, `No ${scriptType} ${coin} account at that path in KeepKey`);
      return deriveUtxoAddress({
        xpub: row.pubkey,
        scriptType,
        networkId,
        change: addressNList[3],
        index: addressNList[4],
      });
    }

    case 'sign_transaction': {
      // Pass-through signing (hdwallet BTCSignTx: inputs, outputs, version, locktime; a memo travels as an
      // opReturnData output). The user approves exactly these inputs and outputs here, then on the device;
      // the app broadcasts.
      const tx = params?.[0];
      if (!Array.isArray(tx?.inputs) || !tx.inputs.length || !Array.isArray(tx?.outputs) || !tx.outputs.length) {
        throw createProviderRpcError(4000, 'sign_transaction needs inputs and outputs');
      }
      if (tx.opReturnData !== undefined) {
        throw createProviderRpcError(4000, 'Send the memo as an opReturnData output, not top-level opReturnData');
      }
      const memoOutput = tx.outputs.find((o: any) => o?.opReturnData);
      if (providerChain === 'zcash' && memoOutput) {
        throw createProviderRpcError(4000, 'Zcash transparent sends cannot carry a memo yet');
      }
      const signBody =
        providerChain === 'zcash'
          ? zcashNu7Plan(tx, networkId)
          : { coin, inputs: tx.inputs, outputs: tx.outputs, version: tx.version, locktime: tx.locktime };
      const memo = memoOutput
        ? new TextDecoder().decode(Uint8Array.from(atob(memoOutput.opReturnData), c => c.charCodeAt(0)))
        : undefined;

      requestInfo.id = uuidv4();
      chrome.runtime.sendMessage({ action: 'TRANSACTION_CONTEXT_UPDATED', id: requestInfo.id });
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
        chain: providerChain,
        requestInfo,
        // The approval card renders these: every input, every output (change marked), memo and the fee.
        unsignedTx: {
          ...signBody,
          memo,
          outputs: signBody.outputs.map((o: any) => ({ ...o, isChange: o.isChange ?? o.addressType === 'change' })),
        },
        type: 'transfer',
        request: params,
        status: 'request',
        timestamp: new Date().toISOString(),
      };
      // @ts-expect-error event shape is wider than the stored type
      if (!(await requestStorage.addEvent(event))) throw Error('Failed to create event!');

      const result = await requireApproval(networkId, requestInfo, providerChain, method, tx);
      if (!result?.success) throw createProviderRpcError(4001, 'User denied transaction');

      const signedTx = await wallet.signViaVault('/utxo/sign-transaction', signBody);
      const response = await requestStorage.getEventById(requestInfo.id);
      if (response) {
        response.signedTx = signedTx;
        await requestStorage.updateEventById(requestInfo.id, response);
      }
      if (!signedTx?.serializedTx)
        throw createProviderRpcError(-32603, 'KeepKey Desktop returned no signed transaction');
      return { serializedTx: signedTx.serializedTx };
    }

    default:
      throw createProviderRpcError(4200, `Method ${method} not supported`);
  }
};
