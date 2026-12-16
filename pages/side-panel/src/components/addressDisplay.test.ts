import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import QRCode from 'qrcode';
import { loadReceiveQr } from './receiveQr';
import { ShowAddress } from './ShowAddress';
import {
  addressForRow,
  deriveReceiveAddress,
  receiveRow,
  showAddressOnDevice,
  supportsAddressDisplay,
} from './addressDisplay';
import { BTC_NETWORK_ID as btc, SOLANA_NETWORK_ID as sol } from './header/headerConstants';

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
    expect(receiveRow(bitcoinAsset, utxo)).toEqual(utxo);
  });
});
