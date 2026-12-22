import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import QRCode from 'qrcode';
import { loadReceiveQr } from './receiveQr';
import { KeepKeyDevice, deviceLayout } from './KeepKeyDevice';
import { ShowAddress } from './ShowAddress';
import {
  addressForRow,
  deriveReceiveAddress,
  detailAddress,
  matchesSelection,
  receiveRow,
  showAddressOnDevice,
  supportsAddressDisplay,
} from './addressDisplay';
import { BTC_NETWORK_ID as btc, SOLANA_NETWORK_ID as sol } from './header/headerConstants';
import { buildAccountList } from './header/headerUtils';

const sendMessage = vi.fn();
const row = { address: 'testAddress', accountIndex: 1, note: 'Test account 1' };
const props = { networkId: sol, address: row.address, row, devicePresent: true };
const zec = 'bip122:00040fe8ec8471911baa1db1266ea15d';

beforeEach(() => {
  sendMessage.mockReset();
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Show on KeepKey', () => {
  it('removes the device comparison sheet and disables its action while viewing saved accounts', () => {
    const offline = { ...props, devicePresent: false };
    const html = renderToStaticMarkup(createElement(ShowAddress, offline));
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain('Connect KeepKey to verify');
    expect(html).not.toContain('Compare address');
    expect(ShowAddress(offline)?.type).not.toBe(ShowAddress(props)?.type);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('renders without requesting device access and remounts checks for a different selection', () => {
    expect(renderToStaticMarkup(createElement(ShowAddress, props))).toContain('Show on KeepKey');
    const original = ShowAddress(props)?.key;
    expect(original).toBeTruthy();
    expect(ShowAddress({ ...props, address: 'another' })?.key).not.toBe(original);
    expect(ShowAddress({ ...props, row: { ...row, accountIndex: 2 } })?.key).not.toBe(original);
    expect(ShowAddress({ ...props, networkId: 'eip155:1' })?.key).not.toBe(original);
    expect(ShowAddress({ ...props, address: '' })).toBeNull();
    expect(ShowAddress({ ...props, networkId: 'hive:beeab0de' })).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('sends only the displayed address, network and exact account selectors', async () => {
    sendMessage.mockResolvedValue({ success: true });
    const account = { ...row, pubkey: 'private-local-field', addressNList: [1, 2, 3] };
    await expect(showAddressOnDevice(sol, account, row.address)).resolves.toEqual({ success: true });
    expect(sendMessage.mock.calls).toEqual([[{ type: 'SHOW_ADDRESS_ON_DEVICE', networkId: sol, ...row }]]);
  });

  it('uses the selected UTXO path by note, never a master key or guessed account index', async () => {
    const pk = { note: 'Native Segwit', script_type: 'p2wpkh', master: 'extended-key', address: 'xpub' };
    expect(addressForRow(btc, pk)).toBe('');
    sendMessage.mockResolvedValueOnce({ address: 'bc1test' }).mockResolvedValueOnce({ success: true });
    const address = await deriveReceiveAddress(btc, pk);
    await showAddressOnDevice(btc, pk, address);
    expect(sendMessage.mock.calls).toEqual([
      [{ type: 'GET_UTXO_ADDRESS', networkId: btc, note: pk.note, scriptType: 'p2wpkh' }],
      [{ type: 'SHOW_ADDRESS_ON_DEVICE', networkId: btc, note: pk.note, address: 'bc1test' }],
    ]);
  });

  it('never exposes an extended key in the account menu while real account addresses remain copyable', () => {
    const key = 'xpub' + 'Q'.repeat(95);
    for (const networkId of [btc, 'bip122:12a765e31ffd4059bada1e25190f6e98', sol, 'eip155:1']) {
      const path = { networks: [networkId], note: 'Test account 0', script_type: 'p2wpkh', master: key };
      expect(buildAccountList([path], networkId, [0])[0].address).toBe('');
      expect(buildAccountList([{ ...path, address: key }], networkId, [0])[0].address).toBe('');
    }
    expect(buildAccountList([{ ...row, networks: [sol] }], sol, [1])[0].address).toBe(row.address);
  });

  it('fails closed on unsupported networks, missing paths, mixed accounts, or wallet changes', async () => {
    expect(supportsAddressDisplay(zec, 't1test')).toBe(true);
    expect(supportsAddressDisplay(zec, 't3test')).toBe(false);
    expect(supportsAddressDisplay(zec, 'u1test')).toBe(false);
    expect(supportsAddressDisplay('eip155:8453')).toBe(true);
    expect(supportsAddressDisplay('eip155:0')).toBe(false);
    expect(supportsAddressDisplay('solana:unknown')).toBe(false);
    expect(await deriveReceiveAddress(btc, {})).toBe('');
    expect((await showAddressOnDevice(sol, row, 'wrong')).success).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
    sendMessage.mockResolvedValueOnce({ success: true, mismatch: true }).mockRejectedValueOnce(new Error());
    expect(await showAddressOnDevice(sol, row, row.address)).toMatchObject({ success: false, mismatch: true });
    expect((await showAddressOnDevice(sol, row, row.address)).success).toBe(false);
  });
});

describe('receive context', () => {
  const eth = 'eip155:1';
  const base = 'eip155:8453';
  const first = { address: '0xA0', accountIndex: 0, networks: [eth, 'eip155:*'] };
  const second = { address: '0xB1', accountIndex: 1, networks: [eth] };
  const selection = { networkId: base, accountIndex: 1, address: '0xb1', pubkeys: [first, second] };

  it('copies and verifies account 1 from the same wallet row on another EVM network', () => {
    expect(detailAddress(selection, selection.pubkeys)).toBe(second.address);
    expect(receiveRow(selection, second)).toBe(second);
    expect(receiveRow(selection, first)).toBeNull();
    expect(detailAddress({ networkId: eth, accountIndex: 1 }, selection.pubkeys)).toBe(second.address);
  });

  it('rejects contradictory address, network, note and account selectors on both pages', () => {
    for (const mismatch of [{ address: first.address }, { note: 'Gone' }, { networkId: sol }, { accountIndex: 0 }]) {
      const mixed = { ...selection, ...mismatch };
      expect(detailAddress(mixed, mixed.pubkeys)).toBe('');
      expect(receiveRow(mixed, second)).toBeNull();
    }
    expect(receiveRow({ ...selection, pubkeys: [{ ...second, accountIndex: 0 }] }, second)).toBeNull();
    expect(detailAddress({ networkId: sol, address: row.address.toUpperCase() }, [row])).toBe('');
  });

  it('handles note-only Desktop paths and never supplies a master key or an unrelated account on a miss', () => {
    const legacy = { note: 'Cosmos account 1', address: 'cosmos1test' };
    const target = { networkId: 'cosmos:cosmoshub-4', note: legacy.note, accountIndex: 1 };
    expect(detailAddress(target, [legacy])).toBe(legacy.address);
    expect(detailAddress(target, [])).toBe('');
    expect(detailAddress(selection, [first])).toBe('');
    expect(detailAddress({ networkId: btc }, [{ address: 'unresolved' }])).toBe('');
    const master = { note: legacy.note, master: 'extended-key' };
    expect(detailAddress(target, [master])).toBe('');
    expect(detailAddress(target, [{ ...master, address: 'xpub' + 'a'.repeat(100) }])).toBe('');
  });

  it('requires a stored context for the requested asset, account and UTXO path before opening a drawer', () => {
    const token = { ...selection, caip: base + '/erc20:token' };
    expect(matchesSelection(token, { ...token, address: second.address })).toBe(true);
    expect(matchesSelection(token, null)).toBe(false);
    expect(matchesSelection(token, { ...token, networkId: eth })).toBe(false);
    expect(matchesSelection(token, { ...token, caip: base + '/slip44:60' })).toBe(false);
    expect(matchesSelection(token, { ...token, accountIndex: 0 })).toBe(false);
    expect(matchesSelection(token, { ...token, address: first.address })).toBe(false);
    const bitcoin = { networkId: btc, note: 'Account 1 Native', script_type: 'p2wpkh' };
    expect(matchesSelection(bitcoin, { ...bitcoin, note: 'Account 0 Native' })).toBe(false);
    expect(matchesSelection(bitcoin, { ...bitcoin, script_type: 'p2pkh' })).toBe(false);
  });

  it('ignores QR data that finishes after a different address has been selected', async () => {
    let finishOld!: (value: string) => void;
    const old = new Promise<string>(resolve => {
      finishOld = resolve;
    });
    vi.spyOn(QRCode, 'toDataURL').mockImplementation((address: string) =>
      address === 'old address' ? old : Promise.resolve('fresh QR'),
    );
    const render = vi.fn();
    const fail = vi.fn();
    const cancel = loadReceiveQr('old address', undefined, render, fail);
    cancel();
    const stop = loadReceiveQr('new address', undefined, render, fail);
    await Promise.resolve();
    finishOld('old QR');
    await old;
    expect(render.mock.calls).toEqual([['fresh QR']]);
    expect(fail).not.toHaveBeenCalled();
    stop();
  });

  it('refuses a row from another wallet or a missing context without defaulting to the first address', () => {
    const asset = { networkId: sol, pubkeys: [row] };
    expect(receiveRow(asset, { ...row })).toEqual(row);
    expect(receiveRow(asset, { ...row, address: 'old' })).toBeNull();
    expect(receiveRow({ ...asset, accountIndex: 0 }, row)).toBeNull();
    expect(receiveRow(asset, null)).toBeNull();
    expect(receiveRow(null, row)).toBeNull();
    const utxo = { note: 'Bitcoin account 1', script_type: 'p2wpkh', pubkey: 'current' };
    const bitcoinAsset = { networkId: btc, note: utxo.note, pubkeys: [utxo] };
    expect(receiveRow(bitcoinAsset, { ...utxo, pubkey: 'previous' })).toBeNull();
    expect(receiveRow(bitcoinAsset, { ...utxo, note: 'Bitcoin account 0' })).toBeNull();
    expect(receiveRow({ ...bitcoinAsset, accountIndex: 0 }, utxo)).toBeNull();
    expect(receiveRow({ ...bitcoinAsset, script_type: 'p2pkh' }, utxo)).toBeNull();
    expect(receiveRow(bitcoinAsset, utxo)).toEqual(utxo);
  });
});

describe('KeepKey device preview', () => {
  it.each([34, 42, 44, 48, 54, 55, 62, 90, 104, 105, 200])(
    'preserves all %i characters and selects a fitting OLED layout',
    length => {
      const address = '5aBcDe84'.repeat(25).slice(0, length);
      const layout = deviceLayout(length);
      const html = renderToStaticMarkup(createElement(KeepKeyDevice, { address }));
      expect(html).toContain('>' + address + '</span>');
      expect(html.includes('kk-oled-qr')).toBe(length <= 54);
      expect(layout.columns * layout.lines).toBeGreaterThanOrEqual(length);
      expect(layout.lines).toBeLessThanOrEqual(6);
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );

  it('renders the action as a miniature without an address and removes the QR after a mismatch', () => {
    const action = renderToStaticMarkup(createElement(ShowAddress, props));
    expect(action).toContain('kk-device-mini');
    expect(action).not.toContain(row.address);
    const html = renderToStaticMarkup(createElement(KeepKeyDevice, { address: row.address, mismatch: true }));
    expect(html).not.toContain('kk-oled-qr');
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
