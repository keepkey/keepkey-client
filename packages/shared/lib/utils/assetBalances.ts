import { ChainToNetworkId } from './chainConfig';

interface AccountIdentity {
  address?: string;
  accountIndex?: number;
  note?: string;
  script_type?: string;
  pubkey?: string;
  master?: string;
  xpub?: string;
}

interface AssetIdentity extends AccountIdentity {
  networkId?: string;
  caip?: string;
  isNative?: boolean;
  token?: boolean;
  pubkeys?: AccountIdentity[];
}

// Older Desktop rows identify an account by its path name.
export function parseAccountIndex(note?: string, accountIndex?: number): number {
  return accountIndex ?? Number(note?.match(/account\s*(\d+)/i)?.[1] ?? 0);
}

export function matchesAddress(networkId: string, expected: string, actual?: string) {
  if (!actual || typeof actual !== 'string' || typeof expected !== 'string') return false;
  return networkId.startsWith('eip155:') ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
}

/** All explicit selectors must designate one wallet row. The address
 * also identifies a non-default account when a balance lacks its index. */
export function findAssetAccount<T extends AssetIdentity & { networks?: string[] }>(asset: AssetIdentity, rows: T[]) {
  const { networkId, note, address, accountIndex } = asset;
  if (!networkId || networkId.startsWith('bip122:')) return undefined;
  return rows.find(row => {
    const networks = row.networks;
    if (
      networks &&
      !networks.includes(networkId) &&
      !(networkId.startsWith('eip155:') && (networks.includes('eip155:1') || networks.includes('eip155:*')))
    )
      return false;
    if (note && row.note !== note) return false;
    if (accountIndex != null && parseAccountIndex(row.note, row.accountIndex) !== accountIndex) return false;
    return !!row.address && (!address || matchesAddress(networkId, address, row.address));
  });
}

// Use the portfolio's public identifier solely to join balance rows to
// paths. A receive address always comes from the worker's derivation.
function belongsToPath(path: AccountIdentity, key: string) {
  return !!key && [path.pubkey, path.master, path.xpub, path.address].includes(key);
}

export function findUtxoAccount<T extends AccountIdentity>(asset: AssetIdentity, paths: T[]) {
  const { note, accountIndex, script_type, pubkey, address } = asset;
  const matches = paths.filter(
    path =>
      (!note || path.note === note) &&
      (!script_type || path.script_type === script_type) &&
      (accountIndex == null || parseAccountIndex(path.note, path.accountIndex) === accountIndex) &&
      (!pubkey || belongsToPath(path, pubkey)),
  );
  if (address) {
    const known = matches.find(path => belongsToPath(path, address));
    if (known) return known;
  }
  // Match the header defaults for a catalog row. Only BTC prefers Native Segwit.
  if (asset.networkId === ChainToNetworkId.BTC) {
    return matches.find(path => path.script_type === 'p2wpkh') ?? matches[0];
  }
  return matches[0];
}

/** Home totals span accounts. An individual account view and its Send
 * form must not borrow a different account's holdings. UTXO portfolios
 * use extended keys rather than the displayed receive address. */
export function accountBalances<T extends AssetIdentity>(asset: AssetIdentity, balances: T[]): T[] {
  const { networkId, address } = asset;
  if (!networkId) return [];
  const rows = balances.filter(row => row.networkId === networkId);
  if (networkId.startsWith('bip122:')) {
    if (!asset.note) return rows;
    const path = findUtxoAccount(asset, asset.pubkeys ?? []);
    if (!path) return [];
    return rows.filter(row => belongsToPath(path, row.pubkey || row.address || ''));
  }
  if (!address) return rows;
  const scoped = new Set(rows.filter(row => row.address).map(row => row.caip));
  return rows.filter(row => {
    if (!row.address) return !asset.accountIndex && !scoped.has(row.caip);
    return matchesAddress(networkId, address, row.address);
  });
}

/** A token is identified by chain and contract, even if two assets have
 * the same symbol. The network-only header selection denotes native gas. */
export function assetBalances<T extends AssetIdentity>(asset: AssetIdentity, balances: T[]): T[] {
  const token =
    asset.token || asset.isNative === false || /\/(erc20|cw20|bep20|spl|trc20|token):/.test(asset.caip ?? '');
  return accountBalances(asset, balances).filter(row =>
    token
      ? !!asset.caip && row.isNative !== true && row.caip === asset.caip
      : !row.token && (row.isNative === true || (row.isNative !== false && !!asset.caip && row.caip === asset.caip)),
  );
}
