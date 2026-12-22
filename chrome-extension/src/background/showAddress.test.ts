import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAccountPaths, ChainToNetworkId as networks, getDefaultPaths } from './chainConfig';
import { SOLANA_DEVNET } from './testnetPresets';
import { deriveUtxoAddress } from './utxoDerive';
import { showAddressOnDevice } from './showAddress';

const read = vi.hoisted(() => vi.fn());
vi.mock('./vaultDeviceAccess', () => ({ readFromVault: read, VAULT_LOCKED_MESSAGE: 'Unlock your KeepKey.' }));

const paths = getDefaultPaths();
const sdk = {};
const H = 0x80000000;
const eth = paths.find(p => p.networks.includes(networks.ETH))!;
const address = '0x' + 'ab'.repeat(20);
const row = { note: eth.note, networks: eth.networks, address, accountIndex: 0, addressNList: eth.addressNList };
const selected = { networkId: networks.ETH, address, accountIndex: 0, note: eth.note };
// Public BIP84 test vector also used by utxoDerive.test.ts.
const xpub =
  'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';

beforeEach(() => {
  read.mockReset();
});

describe('Show on KeepKey', () => {
  it('requests a fresh display of the full Ethereum receive path and ignores only address case', async () => {
    read.mockResolvedValue({ address: address.toUpperCase() });
    for (const networkId of [networks.ETH, 'eip155:84532']) {
      const result = await showAddressOnDevice({ ...selected, networkId }, sdk, [row], paths);
      expect(result).toEqual({ success: true });
      expect(read).toHaveBeenCalledWith(
        sdk,
        '/addresses/eth',
        { address_n: [H + 44, H + 60, H, 0, 0], show_display: true },
        true,
      );
    }
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('resolves a non-default account on a secondary EVM network', async () => {
    const account = paths.find(p => p.note === 'Ethereum account 2')!;
    const secondary = { ...account, address: '0x' + '34'.repeat(20) };
    read.mockResolvedValue({ address: secondary.address });
    const result = await showAddressOnDevice(
      { networkId: networks.BASE, address: secondary.address },
      sdk,
      [row, secondary],
      paths,
    );
    expect(result.success).toBe(true);
    expect(read.mock.calls[0][2].address_n).toEqual([H + 44, H + 60, H + 2, 0, 0]);
  });

  it.each([
    [networks.GAIA, 'cosmos', 118],
    [networks.OSMO, 'osmosis', 118],
    [networks.THOR, 'thorchain', 931],
    [networks.MAYA, 'mayachain', 931],
  ] as const)('uses the correct Cosmos family endpoint for %s', async (networkId, endpoint, coin) => {
    const [path] = buildAccountPaths(networkId, 4);
    const address = endpoint + '1test';
    read.mockResolvedValue({ address });
    const result = await showAddressOnDevice(
      { networkId, address, accountIndex: 4 },
      sdk,
      [{ ...path, address }],
      [...paths, path],
    );
    expect(result.success).toBe(true);
    expect(read).toHaveBeenCalledWith(
      sdk,
      '/addresses/' + endpoint,
      { address_n: [H + 44, H + coin, H + 4, 0, 0], show_display: true },
      true,
    );
  });

  it.each([
    [networks.SOL, networks.SOL, 'Solana account 3', 3, 'solana', [H + 44, H + 501, H + 3, H]],
    [SOLANA_DEVNET.networkId, networks.SOL, 'Solana account 0', 0, 'solana', [H + 44, H + 501, H, H]],
    [networks.TON, networks.TON, 'TON account 0', 0, 'ton', [H + 44, H + 607, H]],
    [networks.TRX, networks.TRX, 'Tron account 0', 0, 'tron', [H + 44, H + 195, H, 0, 0]],
  ] as const)(
    'rebuilds the dynamic receive path for %s',
    async (networkId, stored, note, accountIndex, endpoint, address_n) => {
      const address = 'CaseSensitiveAddress';
      const selection = { networkId, note, address, accountIndex };
      const accounts = [{ networks: [stored], note, address, accountIndex, addressNList: address_n }];
      read.mockResolvedValueOnce({ address }).mockResolvedValueOnce({ address: address.toLowerCase() });
      expect(await showAddressOnDevice(selection, sdk, accounts, paths)).toEqual({ success: true });
      expect(read).toHaveBeenCalledWith(sdk, '/addresses/' + endpoint, { address_n, show_display: true }, true);
      expect(await showAddressOnDevice(selection, sdk, accounts, paths)).toMatchObject({
        success: false,
        mismatch: true,
      });
    },
  );

  it.each([
    [networks.BTC, 'Bitcoin', 'p2wpkh', 84, 0, 1],
    [networks.BTC, 'Bitcoin', 'p2sh-p2wpkh', 49, 0, 0],
    [networks.BTC, 'Bitcoin', 'p2pkh', 44, 0, 2],
    [networks.LTC, 'Litecoin', 'p2wpkh', 84, 2, 0],
    [networks.DOGE, 'Dogecoin', 'p2pkh', 44, 3, 0],
    [networks.DASH, 'Dash', 'p2pkh', 44, 5, 0],
    [networks.BCH, 'BitcoinCash', 'p2pkh', 44, 145, 0],
    [networks.ZEC, 'Zcash', 'p2pkh', 44, 133, 0],
  ] as const)('derives %s from the matching %s %s xpub', async (networkId, coin, script, purpose, slip, index) => {
    const path = paths.find(
      p => p.networks.includes(networkId) && p.script_type === script && p.addressNList[2] === H + index,
    )!;
    const address = deriveUtxoAddress({ xpub, networkId, scriptType: script });
    const pubkey = {
      note: path.note,
      networks: [networkId],
      pubkey: xpub,
      scriptType: script,
      addressNList: path.addressNList,
    };
    read.mockResolvedValueOnce({ address });
    const result = await showAddressOnDevice({ networkId, address, note: path.note }, sdk, [pubkey], paths);
    expect(result).toEqual({ success: true });
    expect(read).toHaveBeenCalledWith(
      sdk,
      '/addresses/utxo',
      {
        address_n: [H + purpose, H + slip, H + index, 0, 0],
        show_display: true,
        coin,
        script_type: script,
      },
      true,
    );
  });

  it('rejects an unverified UTXO address even if the row claims it', async () => {
    const networkId = networks.BTC;
    const btc = paths.find(p => p.networks.includes(networkId) && p.script_type === 'p2wpkh')!;
    const pubkey = { ...btc, address: 'bc1stale', pubkey: xpub };
    const result = await showAddressOnDevice(
      { networkId, address: pubkey.address, note: btc.note },
      sdk,
      [pubkey],
      paths,
    );
    expect(result).toMatchObject({ success: false, mismatch: true });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    { networkId: 'eip155:*' },
    { networkId: 'solana:unknown' },
    { networkId: networks.ZEC, address: 'u1shielded' },
    { networkId: networks.HIVE },
    { address_n: [0] },
    { addressNList: [0] },
    { script_type: 'p2pkh' },
    { endpoint: '/addresses/solana' },
    { accountIndex: -1 },
    { accountIndex: 0.5 },
    { accountIndex: H },
  ])('rejects invalid panel parameters %o before contacting Vault', async params => {
    expect((await showAddressOnDevice({ ...selected, ...params }, sdk, [row], paths)).success).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects a missing or stale account, conflicting path or ambiguous wallet row before device access', async () => {
    for (const accounts of [
      [],
      [row, row],
      [{ ...row, accountIndex: 2 }],
      [{ ...row, note: 'unknown' }],
      [{ ...row, addressNList: [0] }],
      [{ ...row, address: '0x' + '01'.repeat(20) }],
    ]) {
      expect(await showAddressOnDevice(selected, sdk, accounts, paths)).toMatchObject({
        success: false,
        mismatch: true,
      });
    }
    const altered = { ...eth, addressNListMaster: [H + 44, H + 60, H, 1, 0] };
    expect((await showAddressOnDevice(selected, sdk, [row], [altered])).success).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('flags mismatches from the device and never returns the other address', async () => {
    const other = '0x' + '01'.repeat(20);
    read.mockResolvedValue({ address: other });
    const result = await showAddressOnDevice(selected, sdk, [row], paths);
    expect(result).toMatchObject({ success: false, mismatch: true });
    expect(JSON.stringify(result)).not.toContain(other);
  });

  it.each([401, 403, 409, 423, 503])('sanitizes a Vault %s failure', async status => {
    read.mockRejectedValue(Object.assign(new Error('sensitive details'), { status }));
    const result = await showAddressOnDevice(selected, sdk, [row], paths);
    expect(result.success).toBe(false);
    expect(result.error).not.toContain('sensitive details');
    expect(!!result.mismatch).toBe(status === 409);
  });
});
