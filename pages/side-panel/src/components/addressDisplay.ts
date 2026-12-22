import { NETWORK_DISPLAY_NAMES, SOLANA_NETWORK_ID } from './header/headerConstants';
import { findAssetAccount, findUtxoAccount, matchesAddress } from '@extension/shared';
import type { ChainAsset } from './portfolio';

export interface AddressRow {
  address?: string;
  note?: string;
  accountIndex?: number;
  script_type?: string;
  type?: string;
  networks?: string[];
}

export interface AssetSelection extends AddressRow {
  networkId: string;
  caip?: string;
}

export interface PanelContextMessage {
  type: string;
  state?: number;
  id?: string;
  assetContext?: AssetSelection & Partial<ChainAsset> & { nativeCurrency?: { symbol?: string } };
}

/** Reset transient form input, QR and device feedback when the selection changes. */
export function selectionKey(asset?: AssetSelection | null) {
  return JSON.stringify([
    asset?.networkId,
    asset?.caip,
    asset?.note,
    asset?.accountIndex,
    asset?.script_type,
    asset?.address,
  ]);
}

// A failed worker write can leave a perfectly valid address for the *last*
// selection in storage. Never use it for a different asset or account.
export function matchesSelection(expected: AssetSelection, actual?: AssetSelection | null) {
  if (!expected?.networkId || actual?.networkId !== expected.networkId) return false;
  if (expected.caip && expected.caip !== actual.caip) return false;
  if (expected.note && expected.note !== actual.note) return false;
  if (expected.script_type && expected.script_type !== actual.script_type) return false;
  if (expected.accountIndex != null && expected.accountIndex !== actual.accountIndex) return false;
  return (
    !expected.address ||
    expected.networkId.startsWith('bip122:') ||
    matchesAddress(expected.networkId, expected.address, actual.address)
  );
}

export function supportsAddressDisplay(networkId: string, address?: string): boolean {
  if (networkId === 'bip122:00040fe8ec8471911baa1db1266ea15d') return !!address && address.startsWith('t1');
  return (
    /^eip155:[1-9]\d{0,31}$/.test(networkId) ||
    networkId === SOLANA_NETWORK_ID ||
    networkId === 'solana:EtWTRABZaYq6iMfeYKA7Kzv3HTKFbW7R' ||
    networkId === 'tron:27Lqcw' ||
    networkId === 'ton:-239' ||
    (/^(bip122|cosmos):/.test(networkId) && !!NETWORK_DISPLAY_NAMES[networkId])
  );
}

// Only the worker can resolve a UTXO account to a receive address. Never
// display a master key in place of a missing address.
export function addressForRow(networkId: string, row?: AddressRow, derived?: string): string {
  if (!row || !networkId) return '';
  const address = networkId.startsWith('bip122:') ? derived : row.address;
  if (!address || typeof address !== 'string' || !/^[!-~]{1,200}$/.test(address) || /^[a-z]pub.{70}/i.test(address))
    return '';
  return address;
}

/** The detail page's Copy and explorer actions must agree with Receive.
 * An explicit account, note or address must match a current wallet row.
 * An account's master key is never a usable fallback. */
export function detailAddress(selection: AssetSelection, rows: AddressRow[]): string {
  return addressForRow(selection.networkId, findAssetAccount(selection, rows));
}

/** A worker reply can span a network switch. Never pair an out-of-date
 * account reply with a fresh asset, or guess another account on a miss. */
export function receiveRow(asset: any, row: any) {
  if (!asset?.networkId || !row || !Array.isArray(asset.pubkeys)) return null;
  const utxo = asset.networkId.startsWith('bip122:');
  if (utxo && (!row.note || !(row.pubkey || row.master) || !findUtxoAccount(asset, [row]))) return null;
  if (!utxo && !detailAddress(asset, [row])) return null;
  const match = asset.pubkeys.find((pk: any) =>
    utxo
      ? pk.note === row.note && (pk.pubkey || pk.master) === (row.pubkey || row.master)
      : matchesAddress(asset.networkId, row.address, pk.address) && !!detailAddress(asset, [pk]),
  );
  return match ?? null;
}

export async function deriveReceiveAddress(networkId: string, row: AddressRow): Promise<string> {
  if (!networkId.startsWith('bip122:') || !row.note) return '';
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'GET_UTXO_ADDRESS',
      networkId,
      scriptType: row.script_type,
      note: row.note,
    });
    return addressForRow(networkId, row, response?.address);
  } catch {
    return '';
  }
}

export type AddressResult = { success: true } | { success: false; error: string; mismatch?: boolean };

export async function showAddressOnDevice(networkId: string, row: AddressRow, address: string): Promise<AddressResult> {
  if (!address || !supportsAddressDisplay(networkId, address) || addressForRow(networkId, row, address) !== address) {
    return { success: false, error: 'Select an account with a supported receive address.' };
  }
  try {
    // Include only the address rendered for this row, never an entire
    // pubkey record or any host-selected derivation parameters.
    const response = await chrome.runtime.sendMessage({
      type: 'SHOW_ADDRESS_ON_DEVICE',
      networkId,
      address,
      ...(row.note ? { note: row.note } : {}),
      ...(row.accountIndex != null ? { accountIndex: row.accountIndex } : {}),
    });
    if (response?.mismatch === true) return { success: false, mismatch: true, error: 'Do not use this address.' };
    if (response?.success === true) return { success: true };
    if (response?.success === false && typeof response.error === 'string' && response.error) {
      return { success: false, error: response.error };
    }
  } catch {
    // A worker restart can interrupt the check. No result can be inferred.
  }
  return { success: false, error: 'Check the connection to KeepKey Desktop and try again.' };
}
