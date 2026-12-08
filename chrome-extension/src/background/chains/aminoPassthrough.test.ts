import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = 0x80000000;
const ATOM_0 = [H + 44, H + 118, H, 0, 0];
const RUNE_0 = [H + 44, H + 931, H, 0, 0];
const SIGNER = 'cosmos1signer';
const THOR_SIGNER = 'thor1signer';

const mocks = vi.hoisted(() => ({
  signViaVault: vi.fn(),
  readFromVault: vi.fn(),
  addEvent: vi.fn(async () => true),
}));

vi.mock('../wallet', () => ({
  getPubkeys: (networkId: string) =>
    networkId === 'cosmos:cosmoshub-4'
      ? [{ address: SIGNER, addressNList: [H + 44, H + 118, H, 0, 0], networks: [networkId] }]
      : [{ address: THOR_SIGNER, addressNList: [H + 44, H + 931, H, 0, 0], networks: [networkId] }],
  getSdk: () => ({}),
  signViaVault: mocks.signViaVault,
}));
vi.mock('../vaultDeviceAccess', () => ({ readFromVault: mocks.readFromVault }));
vi.mock('@extension/storage', () => ({
  requestStorage: { addEvent: mocks.addEvent, getEventById: async () => ({}), updateEventById: async () => true },
}));
vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });

const { handleAminoPassthrough } = await import('./aminoPassthrough');
const call = (chain: 'cosmos' | 'thorchain', method: string, params: any[], approve = vi.fn()) =>
  handleAminoPassthrough(chain, method, params, {}, approve);

// base64 of bytes that embed the memo, as a TxRaw would.
const txWith = (memo: string) => btoa(`\x0a\x10body${memo}\x12\x04auth`);
const memo = '=:ETH.ETH:0xabc';
const send = {
  account_number: '7',
  chain_id: 'cosmoshub-4',
  sequence: '3',
  memo: 'hi',
  fee: { amount: [{ denom: 'uatom', amount: '5000' }], gas: '200000' },
  msgs: [
    {
      type: 'cosmos-sdk/MsgSend',
      value: { from_address: SIGNER, to_address: 'cosmos1to', amount: [{ denom: 'uatom', amount: '1000' }] },
    },
  ],
};
const deposit = {
  account_number: '9',
  chain_id: 'thorchain-1',
  sequence: '1',
  memo,
  fee: { amount: [{ denom: 'rune', amount: '0' }], gas: '500000000' },
  msgs: [
    {
      type: 'thorchain/MsgDeposit',
      value: { coins: [{ asset: 'THOR.RUNE', amount: '100000000' }], memo, signer: THOR_SIGNER },
    },
  ],
};

beforeEach(() => {
  mocks.signViaVault.mockReset();
  mocks.readFromVault.mockReset();
});

describe('get_address', () => {
  it('serves a cached account without touching Vault', async () => {
    expect(await call('cosmos', 'get_address', [{ addressNList: ATOM_0 }])).toBe(SIGNER);
    expect(mocks.readFromVault).not.toHaveBeenCalled();
  });

  it('asks Vault for another account, and to show it on the device when asked', async () => {
    mocks.readFromVault.mockResolvedValue({ address: 'thor1second' });
    const second = [H + 44, H + 931, H + 1, 0, 0];
    expect(await call('thorchain', 'get_address', [{ addressNList: second }])).toBe('thor1second');
    expect(mocks.readFromVault).toHaveBeenCalledWith(
      {},
      '/addresses/thorchain',
      { address_n: second, show_display: false },
      true,
    );
    await call('thorchain', 'get_address', [{ addressNList: RUNE_0, showDisplay: true }]);
    expect(mocks.readFromVault).toHaveBeenLastCalledWith(
      {},
      '/addresses/thorchain',
      { address_n: RUNE_0, show_display: true },
      true,
    );
  });

  it('refuses a path of another coin', async () => {
    await expect(call('cosmos', 'get_address', [{ addressNList: RUNE_0 }])).rejects.toMatchObject({ code: 4000 });
  });
});

describe('sign_amino', () => {
  it('signs exactly the app’s sign doc after approval and returns the TxRaw', async () => {
    mocks.signViaVault.mockResolvedValue({ serialized: txWith('hi'), signature: 'sig' });
    const approve = vi.fn(async () => ({ success: true }));
    expect(await call('cosmos', 'sign_amino', [{ addressNList: ATOM_0, signDoc: send }], approve)).toEqual({
      serialized: txWith('hi'),
      signature: 'sig',
    });
    expect(approve).toHaveBeenCalledOnce();
    expect(mocks.signViaVault).toHaveBeenCalledWith('/cosmos/sign-amino', { signDoc: send, signerAddress: SIGNER });
    const event = (mocks.addEvent.mock.calls.at(-1) as any)[0];
    expect(event.unsignedTx.signDoc).toEqual(send);
    expect(event.summary).toEqual({ amount: '1000 uatom', fee: '5000 uatom', symbol: '' });
  });

  it('routes a THORChain deposit to the deposit signer and keeps its memo', async () => {
    mocks.signViaVault.mockResolvedValue({ serialized: txWith(memo), signature: 'sig' });
    await call(
      'thorchain',
      'sign_amino',
      [{ addressNList: RUNE_0, signDoc: deposit }],
      vi.fn(async () => ({ success: true })),
    );
    expect(mocks.signViaVault).toHaveBeenCalledWith('/thorchain/sign-amino-deposit', {
      signDoc: deposit,
      signerAddress: THOR_SIGNER,
    });
  });

  it('refuses a signed deposit that lost its memo', async () => {
    mocks.signViaVault.mockResolvedValue({ serialized: txWith('=:BTC.BTC:bc1q'), signature: 'sig' });
    await expect(
      call(
        'thorchain',
        'sign_amino',
        [{ addressNList: RUNE_0, signDoc: deposit }],
        vi.fn(async () => ({ success: true })),
      ),
    ).rejects.toThrow(/missing its memo/);
  });

  it('signs nothing when the user declines', async () => {
    await expect(
      call(
        'cosmos',
        'sign_amino',
        [{ addressNList: ATOM_0, signDoc: send }],
        vi.fn(async () => ({ success: false })),
      ),
    ).rejects.toMatchObject({ code: 4001 });
    expect(mocks.signViaVault).not.toHaveBeenCalled();
  });

  it.each([
    ['another chain', { ...send, chain_id: 'osmosis-1' }],
    ['no msgs', { ...send, msgs: [] }],
    ['an empty fee Desktop would replace', { ...send, fee: { amount: [], gas: '200000' } }],
    [
      'a message from another account',
      { ...send, msgs: [{ ...send.msgs[0], value: { ...send.msgs[0].value, from_address: 'cosmos1other' } }] },
    ],
  ])('refuses %s before asking the user', async (_why, signDoc) => {
    const approve = vi.fn();
    await expect(call('cosmos', 'sign_amino', [{ addressNList: ATOM_0, signDoc }], approve)).rejects.toMatchObject({
      code: 4000,
    });
    expect(approve).not.toHaveBeenCalled();
    expect(mocks.signViaVault).not.toHaveBeenCalled();
  });
});
