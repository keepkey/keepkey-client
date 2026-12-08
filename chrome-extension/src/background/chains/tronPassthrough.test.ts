import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = 0x80000000;
const TRON_0 = [H + 44, H + 195, H, 0, 0];
const TRON_1 = [H + 44, H + 195, H + 1, 0, 0];
const OWNER_0 = 'TOwnerAccount0xxxxxxxxxxxxxxxxxxxx';
const OWNER_1 = 'TOwnerAccount1xxxxxxxxxxxxxxxxxxxx';
const TO = 'TRecipientxxxxxxxxxxxxxxxxxxxxxxxx';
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
  requestStorage: { addEvent: mocks.addEvent, getEventById: async () => ({}), updateEventById: async () => true },
  assetContextStorage: {},
}));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn(async () => undefined) } });
vi.stubGlobal('fetch', mocks.fetch);

const { handleTronRequest } = await import('./tronHandler');
const call = (method: string, params: any[], approve = vi.fn()) =>
  handleTronRequest(method, params, {}, '', null, approve);

// A TronGrid createtransaction result (visible: true), as ShapeShift's Tron adapter builds it.
const tx = (owner: string, data?: string, rawDataHex = `0a02aabb${data ?? ''}5a`) => ({
  txID: 'id',
  visible: true,
  raw_data: {
    contract: [
      { type: 'TransferContract', parameter: { value: { owner_address: owner, to_address: TO, amount: 1500000 } } },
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
    const signed = await call('tron_sign', [tx(OWNER_1, memoHex), { addressNList: TRON_1 }], approve);
    expect(signed.signature).toEqual(['ab'.repeat(65)]);
    expect(approve).toHaveBeenCalledOnce();
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(body.addressNList).toEqual(TRON_1);
    expect(body.raw_tx).toBe(`0a02aabb${memoHex}5a`);
    expect((mocks.addEvent.mock.calls.at(-1) as any)[0].unsignedTx.memo).toBe(memo);
  });

  it('refuses a memo that is not in the bytes being signed', async () => {
    await expect(call('tron_sign', [tx(OWNER_0, memoHex, '0a02aabb5a')])).rejects.toMatchObject({ code: 4000 });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('refuses a transaction owned by another account', async () => {
    await expect(call('tron_sign', [tx(OWNER_1), { addressNList: TRON_0 }])).rejects.toThrow(/does not match/);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('signs nothing when the user declines', async () => {
    await expect(
      call(
        'tron_sign',
        [tx(OWNER_0)],
        vi.fn(async () => ({ success: false })),
      ),
    ).rejects.toMatchObject({
      code: 4001,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
