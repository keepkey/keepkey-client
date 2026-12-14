import { beforeEach, describe, expect, it, vi } from 'vitest';

// BIP84 test vector (abandon x11 about): account 0 zpub.
const ZPUB =
  'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
const H = 0x80000000;

const mocks = vi.hoisted(() => ({
  signViaVault: vi.fn(),
  addEvent: vi.fn(async () => true),
}));

vi.mock('../wallet', () => ({
  getPubkeys: () => [
    { pubkey: 'xpub-legacy-ignored', script_type: 'p2pkh', address_n: [H + 44, H, H] },
    { pubkey: ZPUB, scriptType: 'p2wpkh', address_n: [H + 84, H, H] },
    // Same key reused as a Zcash account so script/hash vectors are known.
    { pubkey: ZPUB, script_type: 'p2pkh', address_n: [H + 44, H + 133, H] },
  ],
  signViaVault: mocks.signViaVault,
}));
vi.mock('@extension/storage', () => ({
  requestStorage: { addEvent: mocks.addEvent, getEventById: async () => ({}), updateEventById: async () => true },
}));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });

const { handleBitcoinRequest } = await import('./bitcoinHandler');
const { handleUtxoPassthrough } = await import('./utxoPassthrough');
const call = (method: string, params: any[], approve = vi.fn()) =>
  handleBitcoinRequest(method, params, {}, '', null, approve);

describe('bitcoin_connect', () => {
  it('returns the native segwit receive address and its public key per account', async () => {
    expect(await call('bitcoin_connect', [])).toEqual([
      {
        address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
        publicKey: '0330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c',
      },
    ]);
  });
});

describe('get_address', () => {
  it('derives receive and change addresses from the cached account key', async () => {
    const at = (change: number, index: number) =>
      call('get_address', [{ addressNList: [H + 84, H, H, change, index], scriptType: 'p2wpkh' }]);
    expect(await at(0, 0)).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(await at(0, 1)).toBe('bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g');
    expect(await at(1, 0)).toBe('bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el');
  });

  it('refuses an account the wallet does not hold', async () => {
    await expect(
      call('get_address', [{ addressNList: [H + 84, H, H + 1, 0, 0], scriptType: 'p2wpkh' }]),
    ).rejects.toThrow(/No p2wpkh Bitcoin account/);
  });
});

describe('sign_transaction', () => {
  const tx = {
    coin: 'Bitcoin',
    inputs: [
      { addressNList: [H + 84, H, H, 0, 0], scriptType: 'p2wpkh', amount: '10000', vout: 0, txid: 'aa', hex: '00' },
    ],
    outputs: [
      { address: 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g', amount: '5000', addressType: 'spend' },
      { addressType: 'spend', opReturnData: btoa('=:ETH.ETH:0xabc'), amount: '0' },
    ],
    version: 1,
    locktime: 0,
  };

  beforeEach(() => mocks.signViaVault.mockReset());

  it('signs exactly the app’s transaction after approval', async () => {
    mocks.signViaVault.mockResolvedValue({ serializedTx: 'deadbeef' });
    const approve = vi.fn(async () => ({ success: true }));
    expect(await call('sign_transaction', [tx], approve)).toEqual({ serializedTx: 'deadbeef' });
    expect(approve).toHaveBeenCalledOnce();
    expect(mocks.signViaVault).toHaveBeenCalledWith('/utxo/sign-transaction', tx);
    // The approval card shows the decoded memo.
    expect((mocks.addEvent.mock.calls.at(-1) as any)[0].unsignedTx.memo).toBe('=:ETH.ETH:0xabc');
  });

  it('signs nothing when the user declines', async () => {
    await expect(
      call(
        'sign_transaction',
        [tx],
        vi.fn(async () => ({ success: false })),
      ),
    ).rejects.toThrow(/denied/);
    expect(mocks.signViaVault).not.toHaveBeenCalled();
  });

  it('refuses a top-level memo, which Desktop would drop', async () => {
    await expect(call('sign_transaction', [{ ...tx, opReturnData: 'memo' }])).rejects.toThrow(/opReturnData output/);
    expect(mocks.signViaVault).not.toHaveBeenCalled();
  });
});

describe('Zcash', () => {
  it('encodes transparent t1 addresses with the two-byte version', async () => {
    const { deriveUtxoAddress } = await import('../utxoDerive');
    // Same account key as the Bitcoin vector; Zcash prefix 0x1cb8 over the same hash160.
    const t1 = deriveUtxoAddress({
      xpub: ZPUB,
      scriptType: 'p2pkh',
      networkId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
    });
    expect(t1).toMatch(/^t1[1-9A-HJ-NP-Za-km-z]{33}$/);
  });
});

describe('Zcash sign_transaction', () => {
  const zec = {
    coin: 'Zcash',
    inputs: [
      {
        addressNList: [H + 44, H + 133, H, 0, 0],
        scriptType: 'p2pkh',
        amount: '50000',
        vout: 1,
        txid: 'ab'.repeat(32),
        hex: '00',
      },
    ],
    outputs: [
      { address: 't1Lz5sUzNoMBWmq8qk1zS4q5A54RgF5e4Ua', amount: '20000', addressType: 'spend' },
      {
        addressNList: [H + 44, H + 133, H, 1, 0],
        scriptType: 'p2pkh',
        amount: '20000',
        addressType: 'change',
        isChange: true,
      },
    ],
    version: 5,
    locktime: 0,
  };

  it('signs a Nu7 transparent plan with each input script derived from the account key', async () => {
    mocks.signViaVault.mockReset().mockResolvedValue({ serializedTx: '0600' });
    await handleUtxoPassthrough('zcash', 'sign_transaction', [zec], {}, async () => ({ success: true }));
    const [route, plan] = mocks.signViaVault.mock.calls[0] as any[];
    expect(route).toBe('/utxo/sign-transaction');
    expect(plan).toMatchObject({
      coin: 'Zcash',
      zcashTransparent: true,
      version: 6,
      versionGroupId: 0xd884b698,
      branchId: 0x77190ad9,
      locktime: 0,
      expiry: 0,
    });
    // hash160 of child 0/0 = the BIP84 vector's witness program.
    expect(plan.inputs[0].scriptPubkey).toBe('76a914c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e288ac');
    expect(plan.outputs[1]).toEqual({
      addressNList: [H + 44, H + 133, H, 1, 0],
      scriptType: 'p2pkh',
      addressType: 'change',
      isChange: true,
      amount: '20000',
    });
  });

  it('refuses a Zcash memo before approval', async () => {
    const approve = vi.fn();
    await expect(
      handleUtxoPassthrough(
        'zcash',
        'sign_transaction',
        [{ ...zec, outputs: [...zec.outputs, { addressType: 'spend', opReturnData: btoa('m'), amount: '0' }] }],
        {},
        approve,
      ),
    ).rejects.toThrow(/memo/);
    expect(approve).not.toHaveBeenCalled();
  });
});
