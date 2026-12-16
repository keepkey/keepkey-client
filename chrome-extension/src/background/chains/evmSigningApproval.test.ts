import { Transaction, Wallet } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleEthereumRequest } from './ethereumHandler';

const mock = vi.hoisted(() => ({
  getPubkeys: vi.fn(),
  signViaVault: vi.fn(),
  getClearSignReport: vi.fn(),
  addEvent: vi.fn(),
  getEventById: vi.fn(),
  updateEventById: vi.fn(),
  removeEventById: vi.fn(),
  getWeb3Provider: vi.fn(),
  makeStaticProvider: vi.fn(),
}));
vi.mock('../wallet', () => mock);
vi.mock('../clearSignReport', () => mock);
vi.mock('./registry', () => mock);
vi.mock('../popup', () => ({}));
vi.mock('../signatureComplete', () => ({ signatureComplete: vi.fn() }));
vi.mock('../activityReport', () => ({ reportActivityToVault: vi.fn() }));
vi.mock('@extension/storage', () => ({ requestStorage: mock, web3ProviderStorage: mock }));
vi.mock('@extension/shared', () => ({ caipToNetworkId: () => 'eip155:1', isRevertError: () => false }));

const key = Wallet.createRandom();
const to = '0x1111111111111111111111111111111111111111';
const report = { transactionFingerprint: 'approved' };
const rpc = {
  getTransactionCount: vi.fn(),
  estimateGas: vi.fn(),
  getFeeData: vi.fn(),
  getBlock: vi.fn(),
  broadcastTransaction: vi.fn(),
};
let card: any;
const approve = vi.fn();
let activeAccount: string;
function handle(method: string, tx: any) {
  return handleEthereumRequest(method, [tx], {}, key.address, null, approve, () => activeAccount);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });
  mock.getWeb3Provider.mockResolvedValue({ chainId: '0x1', networkId: 'eip155:1' });
  mock.makeStaticProvider.mockReturnValue(rpc);
  rpc.getTransactionCount.mockResolvedValue(7);
  rpc.getBlock.mockResolvedValue({ baseFeePerGas: 1n });
  rpc.getFeeData.mockResolvedValue({ gasPrice: 2n });
  rpc.estimateGas.mockResolvedValue(25000n);
  rpc.broadcastTransaction.mockResolvedValue({ hash: '0xtest' });
  mock.getPubkeys.mockReturnValue([{ networks: ['eip155:*'], address: key.address, accountIndex: 2 }]);
  activeAccount = key.address;
  mock.getClearSignReport.mockResolvedValue(report);
  mock.addEvent.mockImplementation(async e => {
    card = structuredClone(e);
    return true;
  });
  mock.getEventById.mockImplementation(async () => card);
  approve.mockResolvedValue({ success: true });
  mock.signViaVault.mockImplementation(async (_, { from, gas, addressNList, ...tx }) => ({
    serialized: await key.signTransaction({ ...tx, type: tx.gasPrice ? 0 : 2 }),
    clearSignReport: report,
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each(['eth_signTransaction', 'eth_sendTransaction'])('%s approval', method => {
  it('carries input-only calldata and finalized fields through every boundary', async () => {
    vi.useFakeTimers();
    const result = await handle(method, { to, input: '0xABCD', gasPrice: '0x2', value: 3 });
    const fields = { from: key.address, to, chainId: 1, value: '0x3', data: '0xabcd', nonce: '0x7', gasPrice: '0x2' };
    expect(rpc.getTransactionCount).toHaveBeenCalledWith(key.address, 'pending');
    expect(rpc.estimateGas).toHaveBeenCalledWith({ from: key.address, to, data: '0xabcd', value: '0x3' });
    expect(card.unsignedTx).toEqual({ ...fields, gasLimit: '0x7530' });
    expect(mock.getClearSignReport).toHaveBeenCalledWith({ chain: 'evm', ...fields, gas: '0x7530' });
    expect(mock.signViaVault).toHaveBeenCalledWith('/eth/sign-transaction', {
      ...fields,
      gasLimit: '0x7530',
      gas: '0x7530',
      addressNList: [0x8000002c, 0x8000003c, 0x80000002, 0, 0],
    });
    const signed = method === 'eth_sendTransaction' ? rpc.broadcastTransaction.mock.calls[0][0] : result;
    expect(Transaction.from(signed)).toMatchObject({
      from: key.address,
      data: '0xabcd',
      value: 3n,
      chainId: 1n,
      nonce: 7,
      gasLimit: 30000n,
      gasPrice: 2n,
    });
  });
  it.each([{ from: to }, { data: '0x', input: '0x01' }, { input: '0xa' }, { gas: '0x01', gasLimit: '0x02' }])(
    'rejects inconsistent input before RPC or approval',
    async invalid => {
      await expect(handle(method, { to, ...invalid })).rejects.toThrow();
      expect(mock.makeStaticProvider).not.toHaveBeenCalled();
      expect(mock.getClearSignReport).not.toHaveBeenCalled();
      expect(approve).not.toHaveBeenCalled();
      expect(mock.signViaVault).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, {}, { transactionFingerprint: 'different' }])(
    'requires the displayed fingerprint after signing',
    async final => {
      mock.signViaVault.mockResolvedValue({ clearSignReport: final });
      await expect(handle(method, { to, gasPrice: '0x1' })).rejects.toThrow(/fingerprint/i);
      expect(mock.signViaVault).toHaveBeenCalledOnce();
      expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
    },
  );
  it('refuses altered signed bytes even when a fingerprint matches', async () => {
    const serialized = await key.signTransaction({
      to,
      nonce: 7,
      gasLimit: 30000,
      gasPrice: 1,
      chainId: 1,
      value: 1,
      type: 0,
    });
    mock.signViaVault.mockResolvedValue({ serialized, clearSignReport: report });
    await expect(handle(method, { to, value: 0, gasPrice: '0x1' })).rejects.toThrow(/differs from the approved/);
    expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
  });
  it('rejects a changed approval card before calling Vault', async () => {
    approve.mockImplementation(async () => {
      card.unsignedTx.value = '0x9';
      return { success: true };
    });
    await expect(handle(method, { to, gasPrice: '0x1' })).rejects.toThrow(/changed since review/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
  it('rejects an account change before calling Vault', async () => {
    approve.mockImplementation(async () => {
      activeAccount = to;
      return { success: true };
    });
    await expect(handle(method, { to, gasPrice: '0x1' })).rejects.toThrow(/account changed/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
});
it('reviews fee changes under a fresh approval and fingerprint', async () => {
  const updated = { transactionFingerprint: 'revised' };
  mock.getClearSignReport.mockResolvedValueOnce(report).mockResolvedValueOnce(updated);
  approve.mockImplementationOnce(async () => {
    card.feeChoice = { source: 'suggested' };
    return { success: true };
  });
  mock.signViaVault.mockImplementationOnce(async (_, { from, gas, addressNList, ...tx }) => ({
    serialized: await key.signTransaction({ ...tx, type: 2 }),
    clearSignReport: updated,
  }));
  const signed = await handle('eth_signTransaction', { to, maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x0' });
  expect(approve).toHaveBeenCalledTimes(2);
  const [first, second] = mock.getClearSignReport.mock.calls;
  expect(first[0].maxFeePerGas).not.toBe(second[0].maxFeePerGas);
  expect(Transaction.from(signed).maxFeePerGas).toBe(BigInt(second[0].maxFeePerGas));
});

it('can sign the approved fields when the initial report was unavailable', async () => {
  mock.getClearSignReport.mockRejectedValue(new Error('Unavailable'));
  const signed = await handle('eth_signTransaction', { to, data: '0xAB', input: '0xab', gasPrice: 1 });
  expect(Transaction.from(signed).data).toBe('0xab');
  expect(mock.updateEventById.mock.calls[0][1].clearSignVerification).toBe('unverified');
});

describe('wallet identity during message and panel approvals', () => {
  const data = {
    types: { Notice: [{ name: 'notice', type: 'string' }] },
    primaryType: 'Notice',
    domain: { chainId: 1 },
    message: { notice: 'Test' },
  };
  const typed = (signer = key.address) =>
    handleEthereumRequest('eth_signTypedData_v4', [signer, data], {}, key.address, null, approve, () => activeAccount);
  const panelSend = () => handle('transfer', { caip: 'eip155:1/slip44:60', recipient: to, amount: '0.1' });

  it('uses the known account path for a typed message', async () => {
    mock.signViaVault.mockResolvedValue({ address: key.address, signature: '0xsig' });
    await expect(typed()).resolves.toBe('0xsig');
    expect(mock.signViaVault).toHaveBeenCalledWith('/eth/sign-typed-data', {
      address: key.address,
      addressNList: [0x8000002c, 0x8000003c, 0x80000002, 0, 0],
      typedData: data,
    });
  });

  it('rejects a site retry that still names the previous wallet', async () => {
    await expect(typed(to)).rejects.toMatchObject({ code: 4100 });
    expect(mock.addEvent).not.toHaveBeenCalled();
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });

  it.each(['typed data', 'panel transfer'])('refuses a missing key instead of signing %s on account 0', async kind => {
    approve.mockImplementation(async () => {
      mock.getPubkeys.mockReturnValue([{ networks: ['eip155:*'], address: to, accountIndex: 0 }]);
      return { success: true };
    });
    await expect(kind === 'typed data' ? typed() : panelSend()).rejects.toMatchObject({ code: 4100 });
    expect(approve).toHaveBeenCalledOnce();
    expect(mock.signViaVault).not.toHaveBeenCalled();
    expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
  });

  it('rejects a typed signature received after changing accounts', async () => {
    mock.signViaVault.mockImplementation(async () => {
      activeAccount = to;
      return { address: key.address, signature: '0xsig' };
    });
    await expect(typed()).rejects.toMatchObject({ code: 4100 });
  });

  it('rejects a typed signature returned for a different wallet', async () => {
    mock.signViaVault.mockResolvedValue({ address: to, signature: '0xsig' });
    await expect(typed()).rejects.toMatchObject({ code: 4100 });
  });
});
