import { ChainToNetworkId as networks, type PathConfig } from './chainConfig';
import { SOLANA_DEVNET } from './testnetPresets';
import { deriveUtxoAddress } from './utxoDerive';
import { readFromVault, VAULT_LOCKED_MESSAGE } from './vaultDeviceAccess';

type Selection = { networkId: string; address: string; note?: string; accountIndex?: number };
type Result = { success: boolean; error?: string; mismatch?: boolean };
type Route = { endpoint: string; slip44: number; coin?: string };
type DisplayBody = { address_n: number[]; show_display: true; coin?: string; script_type?: string };
type WalletRow = {
  networks: string[];
  note?: string;
  accountIndex?: number;
  address?: string;
  addressNList?: readonly number[];
  address_n?: readonly number[];
  pubkey?: string;
  master?: string;
  scriptType?: string;
  script_type?: string;
};

const H = 0x80000000;
const routes = new Map<string, Route>([
  [networks.ETH, { endpoint: 'eth', slip44: 60 }],
  [networks.SOL, { endpoint: 'solana', slip44: 501 }],
  [networks.TRX, { endpoint: 'tron', slip44: 195 }],
  [networks.TON, { endpoint: 'ton', slip44: 607 }],
  [networks.GAIA, { endpoint: 'cosmos', slip44: 118 }],
  [networks.OSMO, { endpoint: 'osmosis', slip44: 118 }],
  [networks.THOR, { endpoint: 'thorchain', slip44: 931 }],
  [networks.MAYA, { endpoint: 'mayachain', slip44: 931 }],
  [networks.BTC, { endpoint: 'utxo', slip44: 0, coin: 'Bitcoin' }],
  [networks.BCH, { endpoint: 'utxo', slip44: 145, coin: 'BitcoinCash' }],
  [networks.DOGE, { endpoint: 'utxo', slip44: 3, coin: 'Dogecoin' }],
  [networks.DASH, { endpoint: 'utxo', slip44: 5, coin: 'Dash' }],
  [networks.LTC, { endpoint: 'utxo', slip44: 2, coin: 'Litecoin' }],
  [networks.ZEC, { endpoint: 'utxo', slip44: 133, coin: 'Zcash' }],
]);

const validIndex = (value: number) => Number.isInteger(value) && value >= 0 && value < H;
const samePath = (path: unknown, expected: number[]) =>
  Array.isArray(path) && expected.length === path.length && expected.every((v, i) => path[i] === v);
const matchesAddress = (actual: unknown, expected: string, evm: boolean) =>
  typeof actual === 'string' && (evm ? actual.toLowerCase() === expected.toLowerCase() : actual === expected);

/** Resolve the panel selection against a current wallet row. Only canonical
 * receive paths may reach Vault. Neither the panel nor the row supplies a path. */
function displayRequest(
  network: string,
  route: Route,
  selection: Selection,
  row: WalletRow,
  paths: PathConfig[],
): DisplayBody | undefined {
  const { endpoint, slip44, coin } = route;
  const includesNetwork = (ids: string[]) =>
    Array.isArray(ids) && (ids.includes(network) || (endpoint === 'eth' && ids.includes('eip155:*')));
  if (!includesNetwork(row?.networks) || (selection.note !== undefined && row.note !== selection.note)) return;
  if (!coin && !matchesAddress(row.address, selection.address, endpoint === 'eth')) return;

  // Solana, Tron and TON are derived outside Vault's batch of configured paths.
  const dynamic = endpoint === 'solana' || endpoint === 'tron' || endpoint === 'ton';
  const path = dynamic ? undefined : paths.find(p => p.note === row.note && includesNetwork(p.networks));
  if (!dynamic && !path) return;
  const index = path ? path.addressNList[2] - H : row.accountIndex;
  if (
    index === undefined ||
    !validIndex(index) ||
    [selection.accountIndex, row.accountIndex, path?.accountIndex].some(i => i !== undefined && i !== index)
  )
    return;

  let purpose = 44;
  let script: string | undefined;
  if (coin) {
    script = path?.script_type;
    if (!script || (row.script_type ?? row.scriptType) !== script) return;
    if (script === 'p2wpkh' && (network === networks.BTC || network === networks.LTC)) purpose = 84;
    else if (script === 'p2sh-p2wpkh' && network === networks.BTC) purpose = 49;
    else if (script !== 'p2pkh') return;
  }

  const account = [H + purpose, H + slip44, H + index];
  const receive = endpoint === 'solana' ? [...account, H] : endpoint === 'ton' ? account : [...account, 0, 0];
  if (path) {
    if (!samePath(path.addressNListMaster, receive)) return;
    if (
      !samePath(path.addressNList, coin ? account : receive) &&
      !(endpoint === 'eth' && samePath(path.addressNList, account))
    )
      return;
  } else if (endpoint === 'solana') {
    if (row.note !== `Solana account ${index}`) return;
  } else {
    if (index !== 0 || row.note !== (endpoint === 'ton' ? 'TON account 0' : 'Tron account 0')) return;
  }
  for (const reported of [row.addressNList, row.address_n]) {
    if (reported !== undefined && !samePath(reported, path?.addressNList ?? receive)) return;
  }
  if (coin) {
    const xpub = row.pubkey || row.master;
    if (!xpub) return;
    const derived = deriveUtxoAddress({ xpub, scriptType: script, networkId: network });
    if (derived !== selection.address) return;
    return { address_n: receive, show_display: true, coin, script_type: script };
  }
  return { address_n: receive, show_display: true };
}

const changed = (): Result => ({
  success: false,
  mismatch: true,
  error: 'This address does not match the current wallet. Do not use it. Reopen Receive after the wallet refreshes.',
});

export async function showAddressOnDevice(
  message: Selection,
  sdk: unknown,
  pubkeys: WalletRow[],
  paths: PathConfig[],
): Promise<Result> {
  if (
    !message ||
    Object.keys(message).some(k => !['type', 'networkId', 'address', 'note', 'accountIndex'].includes(k)) ||
    typeof message.networkId !== 'string' ||
    typeof message.address !== 'string' ||
    !/^[!-~]{1,200}$/.test(message.address) ||
    (message.note !== undefined && (typeof message.note !== 'string' || !message.note)) ||
    (message.accountIndex !== undefined && !validIndex(message.accountIndex))
  )
    return { success: false, error: 'Choose an address in Receive and try again.' };

  const { networkId, address } = message;
  const evm = /^eip155:[1-9]\d{0,31}$/.test(networkId);
  const network = evm ? networks.ETH : networkId === SOLANA_DEVNET.networkId ? networks.SOL : networkId;
  const route = routes.get(network);
  if (!route || (network === networks.ZEC && !address.startsWith('t1'))) {
    return { success: false, error: 'Device display is unavailable for this address type.' };
  }
  if (evm && !/^0x[\da-f]{40}$/i.test(address)) return changed();

  let body: DisplayBody | undefined;
  try {
    for (const row of pubkeys) {
      const candidate = displayRequest(network, route, message, row, paths);
      if (!candidate) continue;
      if (body) return changed();
      body = candidate;
    }
  } catch {
    return changed();
  }
  if (!body) return changed();

  try {
    const reply = await readFromVault(sdk, `/addresses/${route.endpoint}`, body, true);
    if (!reply?.address || typeof reply.address !== 'string') {
      return { success: false, error: 'KeepKey Desktop returned no address. Reconnect and try again.' };
    }
    return matchesAddress(reply.address, address, evm) ? { success: true } : changed();
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status === 409) return changed();
    if (status === 423) return { success: false, error: VAULT_LOCKED_MESSAGE };
    if (status === 401) return { success: false, error: 'Reconnect KeepKey Client to KeepKey Desktop.' };
    if (status === 403) return { success: false, error: 'Address confirmation was declined or blocked.' };
    return { success: false, error: 'Could not confirm the address. Check your KeepKey connection and try again.' };
  }
}
