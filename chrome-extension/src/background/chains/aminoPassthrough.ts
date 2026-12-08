/**
 * Cosmos Hub and THORChain methods for apps that build their own amino transactions (ShapeShift's hdwallet):
 * get_address and pass-through sign_amino. The user approves the exact sign doc here, then on the KeepKey;
 * the app broadcasts.
 */
import { requestStorage } from '@extension/storage';
import { v4 as uuidv4 } from 'uuid';
import { Chain, ChainToNetworkId } from '../chainConfig';
import * as wallet from '../wallet';
import { readFromVault } from '../vaultDeviceAccess';
import { createProviderRpcError } from '../utils';

const H = 0x80000000;
const isDeposit = (m: any) => String(m?.type).endsWith('/MsgDeposit');

// Provider chain → extension chain key, BIP44 coin type, the only chain_id it signs for, and Desktop's route.
const AMINO_CHAINS = {
  cosmos: { chain: Chain.Cosmos, slip44: 118, chainId: 'cosmoshub-4', route: (_msgs: any[]) => '/cosmos/sign-amino' },
  thorchain: {
    chain: Chain.THORChain,
    slip44: 931,
    chainId: 'thorchain-1',
    route: (msgs: any[]) => `/thorchain/sign-amino-${isDeposit(msgs[0]) ? 'deposit' : 'transfer'}`,
  },
} as const;

export type AminoProviderChain = keyof typeof AMINO_CHAINS;

const coinList = (c: any): string =>
  (Array.isArray(c) ? c : c ? [c] : []).map((x: any) => `${x?.amount} ${x?.denom ?? x?.asset}`).join(', ');

// Every memo the sign doc carries (THORChain deposits repeat it inside MsgDeposit).
const memosOf = (signDoc: any): string[] =>
  [signDoc.memo, ...signDoc.msgs.map((m: any) => m?.value?.memo)].filter(
    (m): m is string => typeof m === 'string' && m !== '',
  );

/** True when the memo's UTF-8 bytes are in the signed transaction (base64 TxRaw). */
export const signedCarriesMemo = (serialized: string, memo: string): boolean => {
  let raw: string;
  try {
    raw = atob(serialized);
  } catch {
    return false;
  }
  return raw.includes(String.fromCharCode(...new TextEncoder().encode(memo)));
};

async function addressAt(providerChain: AminoProviderChain, addressNList: unknown, showDisplay = false) {
  const { chain, slip44 } = AMINO_CHAINS[providerChain];
  const p = addressNList as number[];
  if (
    !Array.isArray(p) ||
    p.length !== 5 ||
    p[0] !== H + 44 ||
    p[1] !== H + slip44 ||
    !Number.isInteger(p[2]) ||
    p[2] < H ||
    p[3] !== 0 ||
    p[4] !== 0
  ) {
    throw createProviderRpcError(4000, `${providerChain} needs an m/44'/${slip44}'/account'/0/0 addressNList`);
  }
  if (!showDisplay) {
    const row = wallet
      .getPubkeys(ChainToNetworkId[chain])
      .find((r: any) => r.address && p.every((seg, i) => (r.addressNList ?? r.address_n)?.[i] === seg));
    if (row) return row.address as string;
  }
  // Not cached (another account) or to be shown on the device: Vault derives it, and then knows it as a signer.
  const result = await readFromVault(
    wallet.getSdk(),
    `/addresses/${providerChain}`,
    { address_n: p, show_display: showDisplay },
    true,
  );
  if (typeof result?.address !== 'string' || !result.address) {
    throw createProviderRpcError(-32603, `Vault returned no ${providerChain} address`);
  }
  return result.address;
}

const assertSignDoc = (providerChain: AminoProviderChain, signDoc: any) => {
  const bad = (why: string) => createProviderRpcError(4000, `sign_amino: ${why}`);
  if (!signDoc || typeof signDoc !== 'object') throw bad('needs a signDoc');
  if (signDoc.chain_id !== AMINO_CHAINS[providerChain].chainId) {
    throw bad(`chain_id must be ${AMINO_CHAINS[providerChain].chainId}, got ${signDoc.chain_id}`);
  }
  if (!/^\d+$/.test(String(signDoc.account_number)) || !/^\d+$/.test(String(signDoc.sequence))) {
    throw bad('account_number and sequence must be integers');
  }
  if (
    !Array.isArray(signDoc.msgs) ||
    !signDoc.msgs.length ||
    !signDoc.msgs.every((m: any) => typeof m?.type === 'string' && m.value && typeof m.value === 'object')
  ) {
    throw bad('msgs must be a non-empty list of { type, value }');
  }
  if (signDoc.msgs.some(isDeposit) && !signDoc.msgs.every(isDeposit)) throw bad('cannot mix deposits with other msgs');
  // An empty fee would be replaced by Desktop's default, which the user never approved.
  if (!Array.isArray(signDoc.fee?.amount) || !signDoc.fee.amount.length || !signDoc.fee.gas) {
    throw bad('fee needs amount and gas');
  }
  if (signDoc.memo !== undefined && typeof signDoc.memo !== 'string') throw bad('memo must be a string');
};

export const handleAminoPassthrough = async (
  providerChain: AminoProviderChain,
  method: string,
  params: any[],
  requestInfo: any,
  requireApproval: (networkId: string, requestInfo: any, chain: any, method: string, params: any) => Promise<any>,
): Promise<any> => {
  const { chain, route } = AMINO_CHAINS[providerChain];
  const networkId = ChainToNetworkId[chain];

  switch (method) {
    case 'get_address': {
      const { addressNList, showDisplay } = params?.[0] ?? {};
      return addressAt(providerChain, addressNList, showDisplay === true);
    }

    case 'sign_amino': {
      // Pass-through signing of the app's amino sign doc; the app broadcasts the returned TxRaw (base64).
      const { addressNList, signDoc: doc } = params?.[0] ?? {};
      assertSignDoc(providerChain, doc);
      const signDoc = {
        account_number: String(doc.account_number),
        chain_id: doc.chain_id,
        msgs: doc.msgs,
        memo: doc.memo ?? '',
        sequence: String(doc.sequence),
        fee: doc.fee,
      };
      const signerAddress = await addressAt(providerChain, addressNList);
      for (const m of signDoc.msgs) {
        const from = m.value.from_address ?? m.value.signer ?? m.value.delegator_address;
        if (from !== undefined && from !== signerAddress) {
          throw createProviderRpcError(
            4000,
            `sign_amino: message signer ${from} is not this KeepKey account ${signerAddress}`,
          );
        }
      }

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
        // The approval card renders the sign doc (every msg, memo, fee) and these base-unit totals.
        unsignedTx: { signDoc, signerAddress },
        summary: {
          amount: signDoc.msgs
            .map((m: any) => coinList(m.value.amount ?? m.value.coins))
            .filter(Boolean)
            .join('; '),
          fee: coinList(signDoc.fee.amount),
          symbol: '',
        },
        type: 'transfer',
        request: params,
        status: 'request',
        timestamp: new Date().toISOString(),
      };
      // @ts-expect-error event shape is wider than the stored type
      if (!(await requestStorage.addEvent(event))) throw Error('Failed to create event!');

      const result = await requireApproval(networkId, requestInfo, providerChain, method, params?.[0]);
      if (!result?.success) throw createProviderRpcError(4001, 'User denied transaction');

      const signed = await wallet.signViaVault(route(signDoc.msgs), { signDoc, signerAddress });
      const response = await requestStorage.getEventById(requestInfo.id);
      if (response) {
        response.signedTx = signed;
        await requestStorage.updateEventById(requestInfo.id, response);
      }
      if (typeof signed?.serialized !== 'string' || !signed.serialized) {
        throw createProviderRpcError(-32603, 'KeepKey Desktop returned no signed transaction');
      }
      // A swap without its memo loses the funds: never hand one back.
      if (memosOf(signDoc).some(memo => !signedCarriesMemo(signed.serialized, memo))) {
        throw createProviderRpcError(-32603, 'The signed transaction is missing its memo; do not broadcast it');
      }
      chrome.runtime.sendMessage({ action: 'signature_complete', eventId: requestInfo.id });
      return { serialized: signed.serialized, signature: signed.signature };
    }

    default:
      throw createProviderRpcError(4200, `Method ${method} not supported`);
  }
};
