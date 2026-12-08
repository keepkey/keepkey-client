import { requestStorage } from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import { Chain, ChainToNetworkId, shortListSymbolToCaip, caipToNetworkId } from '../chainConfig';
import * as wallet from '../wallet';
import {
  deriveReceiveChildPubkey,
  deriveUtxoAddress,
  normalizePubkeyRows,
  utxoAccountFromPubkeyRow,
} from '../utxoDerive';
import { createProviderRpcError } from '../utils';
import { broadcastViaPioneer } from '../fetchUtils';
import { buildViaDesktop } from './buildViaDesktop';
import { handleUtxoPassthrough } from './utxoPassthrough';

const TAG = ' | bitcoinHandler | ';

export const handleBitcoinRequest = async (
  method: string,
  params: any[],
  requestInfo: any,
  ADDRESS: string,
  KEEPKEY_WALLET: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  const tag = `${TAG} | handleBitcoinRequest | `;

  switch (method) {
    case 'request_accounts': {
      const networkId = ChainToNetworkId[Chain.Bitcoin];
      const pubkeys = wallet.getPubkeys(networkId);
      // Vault batch rows carry the xpub with an empty address — derive the
      // receive address locally instead of handing dApps empty strings.
      const accounts = pubkeys.map((pubkey: any) => utxoAccountFromPubkeyRow(pubkey, networkId)).filter(Boolean);
      return [accounts];
    }

    case 'bitcoin_connect': {
      // Wallet Standard `bitcoin:connect`: the native segwit (BIP84) receive address of each account, in account
      // order, with its public key (hex).
      const networkId = ChainToNetworkId[Chain.Bitcoin];
      const accountIndex = (r: any) => (r.address_n ?? r.addressNList ?? [])[2] ?? 0;
      const segwitRows = () =>
        normalizePubkeyRows(wallet.getPubkeys(networkId)).filter((r: any) => r.script_type === 'p2wpkh' && r.pubkey);
      // Nothing cached (e.g. the extension restarted while the KeepKey was locked): ask Desktop now. When the KeepKey
      // is locked this throws Desktop's "locked" error, so the app shows why instead of an empty account list.
      if (segwitRows().length === 0) await wallet.refreshPubkeys(true);
      const rows = segwitRows();
      if (rows.length === 0) throw createProviderRpcError(4100, 'No Bitcoin account found in KeepKey Desktop');
      return rows
        .sort((a: any, b: any) => accountIndex(a) - accountIndex(b))
        .map((r: any) => ({
          address: deriveUtxoAddress({ xpub: r.pubkey, scriptType: 'p2wpkh', networkId }),
          publicKey: Array.from(deriveReceiveChildPubkey(r.pubkey), b => b.toString(16).padStart(2, '0')).join(''),
        }));
    }

    case 'request_balance': {
      // Return balance from pubkeys (balance fetching is now separate)
      return [null]; // Balance fetching deferred to Pioneer API HTTP calls
    }

    case 'request_paths': {
      const paths = wallet.getPaths().filter((p: any) => p.networks.includes(ChainToNetworkId[Chain.Bitcoin]));
      return paths;
    }

    case 'transfer': {
      const caip = shortListSymbolToCaip['BTC'];
      console.log(tag, 'caip: ', caip);
      const networkId = caipToNetworkId(caip);

      requestInfo.id = uuidv4();
      chrome.runtime.sendMessage({
        action: 'TRANSACTION_CONTEXT_UPDATED',
        id: requestInfo.id,
      });

      // KeepKey Desktop builds the tx locally (keys, UTXOs, change, fee) before the
      // approval event exists, so the event always carries what will be signed.
      const build = await buildViaDesktop(wallet.getSdk(), caip, params[0], 'Bitcoin');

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
        chain: 'bitcoin',
        requestInfo,
        unsignedTx: build.signBody,
        summary: build.summary,
        type: 'transfer',
        request: params,
        status: 'request',
        timestamp: new Date().toISOString(),
      };
      console.log(tag, 'Requesting approval for event:', event);
      // @ts-expect-error
      const eventSaved = await requestStorage.addEvent(event);
      if (!eventSaved) throw Error('Failed to create event!');

      const result = await requireApproval(networkId, requestInfo, 'bitcoin', method, params[0]);
      console.log(tag, 'result:', result);

      const response = await requestStorage.getEventById(requestInfo.id);
      if (!response) throw Error('Failed to load event for signing!');

      if (result.success) {
        // Use the explicit signing budget (SDK 3.0.1 wrappers default to 30s).
        const signedTx = await wallet.signViaVault(build.signRoute, build.signBody);
        console.log(tag, 'signedTx: ', signedTx);

        response.signedTx = signedTx;
        await requestStorage.updateEventById(requestInfo.id, response);

        try {
          // Broadcast via Pioneer API. fetchJsonWithTimeout enforces an
          // explicit response.ok check + retry on 5xx — without that,
          // a transient Pioneer hiccup (e.g. node failover) would either
          // hang the dApp or surface as a malformed JSON error from the
          // raw `await response.json()` below.
          const txHash: any = await broadcastViaPioneer(caip, signedTx.serializedTx || signedTx);

          response.txid = txHash;
          await requestStorage.updateEventById(requestInfo.id, response);

          chrome.runtime.sendMessage({
            action: 'transaction_complete',
            eventId: requestInfo.id,
            txHash: txHash,
            explorerTxLink: 'https://mempool.space/tx/',
          });
          return txHash;
        } catch (e) {
          console.error(tag, e);
          chrome.runtime.sendMessage({
            action: 'transaction_error',
            eventId: requestInfo.id,
            error: JSON.stringify(e),
          });
          // Re-throw so the dApp sees the actual broadcast error. Without
          // this the case falls through to `default:` below and the dApp
          // gets "Method transfer not supported" instead of the real
          // failure (timeout, HTTP 5xx, etc.).
          throw e instanceof Error ? e : createProviderRpcError(4000, `Broadcast failed: ${String(e)}`);
        }
      } else {
        throw createProviderRpcError(4200, 'User denied transaction');
      }
    }
    default:
      return handleUtxoPassthrough('bitcoin', method, params, requestInfo, requireApproval);
  }
};
