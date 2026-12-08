import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { createBase58check } from '@scure/base';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = 0x80000000;
const TRON_0 = [H + 44, H + 195, H, 0, 0];
const TRON_1 = [H + 44, H + 195, H + 1, 0, 0];
const base58 = createBase58check(sha256);
const addressHex = (fill: string) => '41' + fill.repeat(20);
const address = (fill: string) => base58.encode(hexToBytes(addressHex(fill)));
const OWNER_0 = address('11');
const OWNER_1 = address('22');
const TO = address('33');
const memo = '=:BTC.BTC:bc1q';
const memoHex = Buffer.from(memo).toString('hex');

const mocks = vi.hoisted(() => ({
  readFromVault: vi.fn(),
  addEvent: vi.fn(async () => true),
  fetch: vi.fn(),
}));

vi.mock('../wallet', () => ({
  getAddressForNetwork: () => OWNER_0,
  getPubkeys: () => [],
  getSdk: () => ({ getClient: () => ({ getApiKey: () => 'key' }) }),
}));
vi.mock('../vaultDeviceAccess', () => ({ readFromVault: mocks.readFromVault, VAULT_LOCKED_MESSAGE: 'locked' }));
vi.mock('../firmware', () => ({ requireMessageSigningFirmware: vi.fn() }));
vi.mock('@extension/storage', () => ({
  requestStorage: {
    addEvent: mocks.addEvent,
    getEventById: async () => ({}),
    updateEventById: async () => true,
    removeEventById: async () => true,
  },
  assetContextStorage: {},
}));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn(async () => undefined) } });
vi.stubGlobal('fetch', mocks.fetch);

const { handleTronRequest } = await import('./tronHandler');
const call = (method: string, params: any[], approve = vi.fn()) =>
  handleTronRequest(method, params, {}, '', null, approve);

// Minimal protobuf for protocol.Transaction.raw with one TransferContract.
const varint = (n: number): string =>
  n < 128 ? n.toString(16).padStart(2, '0') : ((n % 128) + 128).toString(16) + varint(Math.floor(n / 128));
const field = (tag: number, hex: string) => varint(tag) + varint(hex.length / 2) + hex;
const encode = (ownerFill: string, data?: string) => {
  const value = field(10, addressHex(ownerFill)) + field(18, addressHex('33')) + varint(24) + varint(1500000);
  const url = Buffer.from('type.googleapis.com/protocol.TransferContract').toString('hex');
  const contract = varint(8) + varint(1) + field(18, field(10, url) + field(18, value));
  return (data ? field(82, data) : '') + field(90, contract);
};

// A TronGrid createtransaction result (visible: true), as ShapeShift's Tron adapter builds it.
const tx = (ownerFill: string, data?: string, rawDataHex = encode(ownerFill, data)) => ({
  txID: bytesToHex(sha256(hexToBytes(rawDataHex))),
  visible: true,
  raw_data: {
    contract: [
      {
        type: 'TransferContract',
        parameter: {
          type_url: 'type.googleapis.com/protocol.TransferContract',
          value: { owner_address: address(ownerFill), to_address: TO, amount: 1500000 },
        },
      },
    ],
    ...(data && { data }),
  },
  raw_data_hex: rawDataHex,
});

beforeEach(() => {
  mocks.readFromVault.mockReset();
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ signature: 'ab'.repeat(65) }) });
});

describe('get_address', () => {
  it('serves account 0 from the cache and other accounts from Vault', async () => {
    expect(await call('get_address', [{ addressNList: TRON_0 }])).toBe(OWNER_0);
    expect(mocks.readFromVault).not.toHaveBeenCalled();
    mocks.readFromVault.mockResolvedValue({ address: OWNER_1 });
    expect(await call('get_address', [{ addressNList: TRON_1 }])).toBe(OWNER_1);
    expect(mocks.readFromVault).toHaveBeenCalledWith(
      expect.anything(),
      '/addresses/tron',
      { address_n: TRON_1, show_display: false },
      true,
    );
  });

  it('refuses a non-Tron path', async () => {
    await expect(call('get_address', [{ addressNList: [H + 44, H + 60, H, 0, 0] }])).rejects.toMatchObject({
      code: 4000,
    });
  });
});

describe('tron_sign with an account path', () => {
  it('signs the raw bytes with that account after approval, showing the memo', async () => {
    mocks.readFromVault.mockResolvedValue({ address: OWNER_1 });
    const approve = vi.fn(async () => ({ success: true }));
    const signed = await call('tron_sign', [tx('22', memoHex), { addressNList: TRON_1 }], approve);
    expect(signed.signature).toEqual(['ab'.repeat(65)]);
    expect(approve).toHaveBeenCalledOnce();
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(body.addressNList).toEqual(TRON_1);
    expect(body.raw_tx).toBe(encode('22', memoHex));
    expect((mocks.addEvent.mock.calls.at(-1) as any)[0].unsignedTx.memo).toBe(memo);
  });

  it('refuses a memo that is not in the bytes being signed', async () => {
    await expect(call('tron_sign', [tx('11', memoHex, encode('11'))])).rejects.toMatchObject({ code: -32602 });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('refuses a transaction owned by another account', async () => {
    await expect(call('tron_sign', [tx('22'), { addressNList: TRON_0 }])).rejects.toThrow(/does not match/);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('signs nothing when the user declines', async () => {
    await expect(
      call(
        'tron_sign',
        [tx('11')],
        vi.fn(async () => ({ success: false })),
      ),
    ).rejects.toMatchObject({
      code: 4001,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
