import { assetBalances, ChainToNetworkId, FIRMWARE_GATED_CHAINS } from '@extension/shared';

export type FirmwareVersion = { major: number; minor: number; patch: number };

export interface ChainAsset {
  networkId: string;
  caip: string;
  name: string;
  symbol: string;
  icon?: string;
  isNative?: boolean;
  token?: boolean;
  address?: string;
  accountIndex?: number;
}

export interface BalanceRow extends ChainAsset {
  balance?: string | number;
  amount?: string | number;
  valueUsd?: string | number;
  statusText?: string;
  priceUnavailable?: boolean;
  priceUsd?: string | number;
}

// Visibility is a UI preference. The registry also holds dApp-added RPC
// settings and testnets. Removing a row from Home must never delete those.
export const HIDDEN_CHAINS_KEY = 'keepkey-hidden-chains';
const firstNetworks = [ChainToNetworkId.ETH, ChainToNetworkId.SOL, ChainToNetworkId.BTC];

function rank(id: string) {
  const index = firstNetworks.indexOf(id);
  return index < 0 ? firstNetworks.length : index;
}

export function requiredFirmware(networkId: string, version: FirmwareVersion | null) {
  const min = FIRMWARE_GATED_CHAINS[networkId];
  if (!min) return null;
  if (!version) return min.label;
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (version[key] !== min[key]) return version[key] > min[key] ? null : min.label;
  }
  return null;
}

function numberOrNull(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

const amount = (row: BalanceRow) => numberOrNull(row.balance ?? row.amount);
const usd = (row: BalanceRow) => numberOrNull(row.valueUsd) ?? 0;
const funded = (row: BalanceRow) => (amount(row) ?? 0) > 0 || usd(row) > 0;

function quantityOf(rows: BalanceRow[]) {
  const amounts = rows.map(amount);
  return amounts.length && amounts.every(n => n !== null) ? amounts.reduce((sum, n) => sum + n, 0) : null;
}

// Home aggregates the network. Asset detail shows only the asset whose
// symbol is printed next to the amount, including tokens with the same ticker.
export function assetHolding(asset: ChainAsset, balances: BalanceRow[]) {
  const rows = assetBalances(asset, balances);
  const quantity = quantityOf(rows);
  const total = rows.reduce((sum, b) => sum + usd(b), 0);
  return {
    quantity,
    value: total || (quantity === 0 && !rows.some(b => b.priceUnavailable) ? 0 : null),
    price: rows.map(b => numberOrNull(b.priceUsd)).find(p => p !== null && p > 0) ?? 0,
  };
}

export function summarizeChain(asset: ChainAsset, rows: BalanceRow[]) {
  const native = rows.filter(b => b.isNative === true || (b.isNative !== false && b.caip === asset.caip));
  const quantity = quantityOf(native);
  const tokens = rows.filter(b => !native.includes(b) && funded(b));
  const total = rows.reduce((sum, b) => sum + usd(b), 0);
  const held = rows.some(funded);
  return {
    quantity,
    held,
    tokenCount: new Set(tokens.map(b => b.caip)).size,
    value: total || (quantity !== null && !held && !rows.some(b => b.priceUnavailable) ? 0 : null),
    status: native.find(b => b.statusText)?.statusText,
    native,
    tokens,
  };
}

export function buildPortfolio(
  assets: ChainAsset[],
  balances: BalanceRow[],
  firmware: FirmwareVersion | null,
  hidden: ReadonlySet<string>,
) {
  const byNetwork = new Map<string, BalanceRow[]>();
  for (const row of balances) {
    const rows = byNetwork.get(row.networkId) ?? [];
    rows.push(row);
    byNetwork.set(row.networkId, rows);
  }

  const chains = assets.map(asset => ({
    asset,
    required: requiredFirmware(asset.networkId, firmware),
    ...summarizeChain(asset, byNetwork.get(asset.networkId) ?? []),
  }));
  // Empty networks are useful receive targets. Positive holdings always
  // outrank empty networks, even if no fiat price is available.
  const visible = chains
    .filter(c => !hidden.has(c.asset.networkId) && (!c.required || c.held))
    .sort(
      (a, b) =>
        Number(b.held) - Number(a.held) ||
        (b.value ?? 0) - (a.value ?? 0) ||
        rank(a.asset.networkId) - rank(b.asset.networkId) ||
        a.asset.name.localeCompare(b.asset.name),
    );
  const enabled = visible.filter(c => !c.required);
  // Receive uses the catalog for native assets. The worker resolves the
  // selected account. Never copy a portfolio row's xpub into an address.
  const receiveAssets = enabled.flatMap(c => [c.asset, ...c.tokens]);
  const native = enabled
    .flatMap(c => c.native)
    .sort((a, b) => usd(b) - usd(a) || Number(funded(b)) - Number(funded(a)) || rank(a.networkId) - rank(b.networkId));
  const sendAsset = native[0] ?? enabled.flatMap(c => c.tokens).sort((a, b) => usd(b) - usd(a))[0];
  const total = balances.reduce((sum, row) => sum + usd(row), 0);
  return {
    chains,
    visible,
    receiveAssets,
    sendAsset,
    total: total || (balances.some(row => amount(row) !== null) && !balances.some(funded) ? 0 : null),
    excluded: new Set(chains.filter(c => c.required || hidden.has(c.asset.networkId)).map(c => c.asset.networkId)),
  };
}

export type Portfolio = ReturnType<typeof buildPortfolio>;
