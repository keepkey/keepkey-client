import { AbiCoder, getAddress, MaxUint256, Transaction, Wallet, type TransactionRequest } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleEthereumRequest } from './ethereumHandler';

const mock = vi.hoisted(() => ({
  getPubkeys: vi.fn(),
  getDeviceInfo: vi.fn(),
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
vi.mock('@extension/shared', async () => ({
  ...(await import('../../../../packages/shared/lib/utils/allowanceLimit')),
  caipToNetworkId: () => 'eip155:1',
  isRevertError: () => false,
}));

const key = Wallet.createRandom();
const to = '0x1111111111111111111111111111111111111111';
const report = { transactionFingerprint: 'approved' };
const rpc = {
  call: vi.fn(),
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
// Simulate Vault at the boundary it receives, including account and gas aliases.
type VaultTx = TransactionRequest & { gas: string; addressNList: number[] };
function fixtureSigner(clearSignReport: object, changedData?: string) {
  return async (_route: string, { from, gas, addressNList, ...tx }: VaultTx) => {
    expect(from).toBe(key.address);
    expect(gas).toBe(tx.gasLimit);
    expect(addressNList).toEqual([0x8000002c, 0x8000003c, 0x80000002, 0, 0]);
    return {
      serialized: await key.signTransaction({ ...tx, type: tx.gasPrice ? 0 : 2, data: changedData ?? tx.data }),
      clearSignReport,
    };
  };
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
  mock.signViaVault.mockImplementation(fixtureSigner(report));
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
  mock.signViaVault.mockImplementationOnce(fixtureSigner(updated));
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

// Vault 1.7.8 observed an unlimited ERC-20 Approval, then 7.14.2 refused its display.
// The first decision must never sign when the user asks to review a different amount.
describe('spending limits with the existing Vault report and signing endpoints', () => {
  const spender = '0x2222222222222222222222222222222222222222';
  const prefix = '0x095ea7b3' + spender.slice(2).padStart(64, '0');
  const unlimited = prefix + 'f'.repeat(64);
  const tx = { to, data: unlimited, gasPrice: '0x2' };
  const limited = prefix + (1250000).toString(16).padStart(64, '0');
  const observed = (value: string, fp: string) => ({
    chain: 'Ethereum',
    protectionLevel: 'P4',
    transactionFingerprint: fp,
    simulation: {
      status: 'success',
      authorityChanges: [
        {
          kind: 'allowance',
          confidence: 'observed',
          assetOrAccount: to,
          authority: spender,
          value,
          unlimited: value === MaxUint256.toString(),
          revoked: false,
        },
      ],
    },
  });
  const original = observed(MaxUint256.toString(), 'approved');
  const revised = observed('1250000', 'revised');
  const choose = () => {
    card.allowanceChoice = { source: 'limit', amount: '1.25' };
    return { success: true };
  };
  beforeEach(() => {
    rpc.call.mockImplementation(async ({ data }) =>
      data === '0x313ce567'
        ? AbiCoder.defaultAbiCoder().encode(['uint8'], [6])
        : AbiCoder.defaultAbiCoder().encode(['string'], ['TOKEN']),
    );
    mock.getClearSignReport.mockResolvedValueOnce(original).mockResolvedValue(revised);
  });
  it.each(['eth_signTransaction', 'eth_sendTransaction'])(
    're-reviews the exact limit on %s before one signature',
    async method => {
      vi.useFakeTimers();
      let firstId: string;
      approve
        .mockImplementationOnce(async () => {
          firstId = card.id;
          expect(card.allowanceReview).toMatchObject({
            stage: 'choose',
            spender,
            token: to,
            decimals: 6,
            symbol: 'TOKEN',
          });
          expect(card.unsignedTx.data).toBe(unlimited);
          return choose();
        })
        .mockImplementationOnce(async () => {
          expect(card.id).not.toBe(firstId);
          expect(card.allowanceReview).toMatchObject({ stage: 'review', amount: '1.25', baseUnits: '1250000' });
          expect(card.request[0].data).toBe(limited);
          expect(card.unsignedTx.data).toBe(limited);
          expect(card.clearSignReport).toEqual(revised);
          expect(mock.signViaVault).not.toHaveBeenCalled();
          return { success: true };
        });
      mock.signViaVault.mockImplementationOnce(fixtureSigner(revised));
      const result = await handle(method, tx);
      expect(approve).toHaveBeenCalledTimes(2);
      const [one, two] = mock.getClearSignReport.mock.calls;
      expect(two[0]).toEqual({ ...one[0], data: limited });
      expect(mock.signViaVault).toHaveBeenCalledOnce();
      expect(mock.signViaVault).toHaveBeenCalledWith(
        '/eth/sign-transaction',
        expect.objectContaining({ to, data: limited }),
      );
      const bytes = method === 'eth_signTransaction' ? result : rpc.broadcastTransaction.mock.calls[0][0];
      expect(Transaction.from(bytes).data).toBe(limited);
      expect(tx.data).toBe(unlimited);
    },
  );
  it.each(['', '0', '-1', '1e2', '1.0000001', MaxUint256.toString()])(
    'rejects invalid or non-finite limit %s',
    async amount => {
      approve.mockImplementationOnce(async () => {
        card.allowanceChoice = { source: 'limit', amount };
        return { success: true };
      });
      await expect(handle('eth_signTransaction', tx)).rejects.toThrow(/valid spending limit/);
      expect(mock.signViaVault).not.toHaveBeenCalled();
    },
  );
  it('requires an explicit decision, including to keep unlimited', async () => {
    await expect(handle('eth_signTransaction', tx)).rejects.toThrow(/valid spending limit/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
  it('can refuse the revised card without any signature', async () => {
    approve.mockImplementationOnce(choose).mockResolvedValueOnce({ success: false });
    await expect(handle('eth_sendTransaction', tx)).rejects.toThrow(/denied/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
    expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
  });
  it('combines changed fees and a limit in a single fresh review', async () => {
    approve
      .mockImplementationOnce(async () => {
        card.feeChoice = { source: 'suggested' };
        return choose();
      })
      .mockResolvedValueOnce({ success: false });
    await expect(
      handle('eth_sendTransaction', { to, input: unlimited, maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x0' }),
    ).rejects.toThrow(/denied/);
    const [one, two] = mock.getClearSignReport.mock.calls;
    expect(two[0].maxFeePerGas).not.toBe(one[0].maxFeePerGas);
    expect(two[0].data).toBe(limited);
    expect(approve).toHaveBeenCalledTimes(2);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
  it.each(['stale', 'blocked', 'amount', 'token', 'spender', 'revert', 'unavailable'])(
    'stops before signing on %s report',
    async reason => {
      const bad = structuredClone(revised);
      const change = bad.simulation.authorityChanges[0];
      if (reason === 'stale') bad.transactionFingerprint = 'approved';
      if (reason === 'blocked') bad.protectionLevel = 'P0';
      if (reason === 'amount') change.value = '1250001';
      if (reason === 'token') change.assetOrAccount = spender;
      if (reason === 'spender') change.authority = to;
      if (reason === 'revert') bad.simulation.status = 'revert';
      if (reason === 'unavailable') mock.getClearSignReport.mockRejectedValue(new Error('report unavailable'));
      else mock.getClearSignReport.mockResolvedValue(bad);
      approve.mockImplementationOnce(choose);
      await expect(handle('eth_signTransaction', tx)).rejects.toThrow();
      expect(approve).toHaveBeenCalledOnce();
      expect(mock.signViaVault).not.toHaveBeenCalled();
    },
  );
  it('never falls back to unlimited on a changed wallet during review', async () => {
    approve.mockImplementationOnce(choose).mockImplementationOnce(async () => {
      activeAccount = to;
      return { success: true };
    });
    await expect(handle('eth_sendTransaction', tx)).rejects.toThrow(/account changed/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
  it('checks the displayed amount against the original decision', async () => {
    approve.mockImplementationOnce(choose).mockImplementationOnce(async () => {
      card.allowanceReview.amount = '1';
      return { success: true };
    });
    await expect(handle('eth_sendTransaction', tx)).rejects.toThrow(/changed since review/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
  it('handles an explicit original request and the 7.14.2 failure without retry or broadcast', async () => {
    approve.mockImplementationOnce(async () => {
      card.allowanceChoice = { source: 'original' };
      return { success: true };
    });
    mock.signViaVault.mockRejectedValueOnce(new Error('Ethereum amount too large'));
    await expect(handle('eth_sendTransaction', tx)).rejects.toThrow(/choose a spending limit/i);
    expect(mock.signViaVault).toHaveBeenCalledOnce();
    expect(mock.signViaVault.mock.calls[0][1].data).toBe(unlimited);
    expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
  });
  it.each([prefix + '0'.repeat(64), limited, unlimited + '00', '0xa9059cbb' + unlimited.slice(10)])(
    'leaves other calldata intact',
    async data => {
      const signed = await handle('eth_signTransaction', { ...tx, data });
      expect(card.allowanceReview).toBeUndefined();
      expect(approve).toHaveBeenCalledOnce();
      expect(Transaction.from(signed).data).toBe(data);
    },
  );
  it('preserves the explicit unlimited decision when decimals cannot be verified', async () => {
    rpc.call.mockResolvedValue('0x');
    approve.mockImplementationOnce(async () => {
      expect(card.allowanceReview).toMatchObject({ stage: 'choose', decimals: null, amount: 'Unlimited' });
      card.allowanceChoice = { source: 'original' };
      return { success: true };
    });
    const signed = await handle('eth_signTransaction', tx);
    expect(Transaction.from(signed).data).toBe(unlimited);
  });
  it('does not guess decimals or silently sign when an edit cannot be verified', async () => {
    rpc.call.mockResolvedValue('0x');
    approve.mockImplementationOnce(choose);
    await expect(handle('eth_signTransaction', tx)).rejects.toThrow(/valid spending limit/);
    expect(mock.signViaVault).not.toHaveBeenCalled();
  });
  describe('Uniswap USDT to Permit2', () => {
    const usdt = getAddress('0xdac17f958d2ee523a2206206994597c13d831ec7');
    const permit2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
    const data = '0x095ea7b3' + permit2.slice(2).padStart(64, '0') + 'f'.repeat(64);
    const request = { to: usdt, data, maxFeePerGas: '0x11b3dc40', maxPriorityFeePerGas: '0x5f5e100' };
    const allowanceReport = (amount: string, fingerprint: string) => {
      const review = observed(amount, fingerprint);
      Object.assign(review.simulation.authorityChanges[0], { assetOrAccount: usdt.toLowerCase(), authority: permit2 });
      return review;
    };
    const device = (minor: number, patch: number) =>
      mock.getDeviceInfo.mockReturnValue({
        features: { major_version: 7, minor_version: minor, patch_version: patch },
      });
    const originalChoice = async () => {
      card.allowanceChoice = { source: 'original' };
      card.feeChoice = { source: 'suggested' };
      return { success: true };
    };
    beforeEach(() => {
      rpc.call.mockResolvedValue('0x');
      mock.getClearSignReport.mockReset().mockResolvedValueOnce(allowanceReport(MaxUint256.toString(), 'first'));
    });
    it('keeps the exact maximum and full spender through a fee change and one signature', async () => {
      device(16, 0);
      const latest = allowanceReport(MaxUint256.toString(), 'second');
      mock.getClearSignReport.mockResolvedValue(latest);
      approve.mockImplementationOnce(originalChoice).mockImplementationOnce(async () => {
        expect(card.allowanceReview).toMatchObject({
          token: usdt,
          spender: getAddress(permit2),
          stage: 'review',
          amount: 'Unlimited',
        });
        expect(card.unsignedTx.data).toBe(data);
        expect(mock.signViaVault).not.toHaveBeenCalled();
        return { success: true };
      });
      mock.signViaVault.mockImplementationOnce(fixtureSigner(latest));
      const result = Transaction.from(await handle('eth_signTransaction', request));
      expect(result.data).toBe(data);
      expect(result.to).toBe(usdt);
      expect(result.from).toBe(key.address);
      expect(result.maxFeePerGas).not.toBe(BigInt(request.maxFeePerGas));
      expect(mock.signViaVault).toHaveBeenCalledOnce();
      expect(approve).toHaveBeenCalledTimes(2);
    });
    it('stops the known 7.14.2 refusal before a fee-only retry can reach Desktop', async () => {
      device(14, 2);
      approve.mockImplementationOnce(originalChoice);
      await expect(handle('eth_sendTransaction', request)).rejects.toThrow(/7\.14\.2/);
      expect(card.allowanceReview).toMatchObject({ decimals: 6, symbol: 'USDT', incompatibleFirmware: '7.14.2' });
      expect(mock.signViaVault).not.toHaveBeenCalled();
      expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
    });
    it('rechecks firmware if version data arrives during fee review', async () => {
      mock.getClearSignReport.mockResolvedValue(allowanceReport(MaxUint256.toString(), 'second'));
      approve.mockImplementationOnce(originalChoice).mockImplementationOnce(async () => {
        device(14, 2);
        return { success: true };
      });
      await expect(handle('eth_sendTransaction', request)).rejects.toThrow(/7\.14\.2/);
      expect(approve).toHaveBeenCalledTimes(2);
      expect(mock.signViaVault).not.toHaveBeenCalled();
    });
    it('does not submit a known unsupported maximum if the report is unavailable', async () => {
      device(14, 2);
      mock.getClearSignReport.mockReset().mockRejectedValue(new Error('No simulation'));
      await expect(handle('eth_sendTransaction', { to: usdt, data, gasPrice: '0x2' })).rejects.toThrow(/7\.14\.2/);
      expect(card.allowanceReview).toBeUndefined();
      expect(mock.signViaVault).not.toHaveBeenCalled();
      expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
    });
    it('does not reuse the Ethereum token table on another chain', async () => {
      device(14, 2);
      mock.getWeb3Provider.mockResolvedValue({ chainId: '0x89', networkId: 'eip155:137' });
      approve.mockImplementationOnce(choose);
      await expect(handle('eth_signTransaction', { to: usdt, data, gasPrice: '0x2' })).rejects.toThrow(
        /valid spending limit/,
      );
      expect(card.allowanceReview.decimals).toBeNull();
      expect(card.allowanceReview.incompatibleFirmware).toBeUndefined();
      expect(mock.signViaVault).not.toHaveBeenCalled();
    });
    it('refuses finite edits if the reported decimals conflict with the mainnet table', async () => {
      rpc.call.mockResolvedValue(AbiCoder.defaultAbiCoder().encode(['uint8'], [18]));
      approve.mockImplementationOnce(choose);
      await expect(handle('eth_signTransaction', request)).rejects.toThrow(/valid spending limit/);
      expect(mock.signViaVault).not.toHaveBeenCalled();
    });
    it('rejects a changed maximum in the signed response even when its report matches', async () => {
      device(16, 0);
      const latest = allowanceReport(MaxUint256.toString(), 'second');
      mock.getClearSignReport.mockResolvedValue(latest);
      approve.mockImplementationOnce(originalChoice).mockResolvedValueOnce({ success: true });
      mock.signViaVault.mockImplementationOnce(fixtureSigner(latest, data.slice(0, -1) + 'e'));
      await expect(handle('eth_sendTransaction', request)).rejects.toThrow(
        /signed transaction|signed Ethereum|match|calldata/i,
      );
      expect(mock.signViaVault).toHaveBeenCalledOnce();
      expect(rpc.broadcastTransaction).not.toHaveBeenCalled();
    });
  });
});
