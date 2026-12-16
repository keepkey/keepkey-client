import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelWalletApprovals, decidePendingApproval, handleWalletRequest } from './methods';
import { getPendingRequests } from './providerLog';

const mock = vi.hoisted(() => ({
  addEvent: vi.fn(),
  getEventById: vi.fn(),
  removeEventById: vi.fn(),
  updateEventById: vi.fn(),
  openSidePanel: vi.fn(),
  setApprovalBadge: vi.fn(),
  sign: vi.fn(),
}));
vi.mock('@extension/storage', () => ({ requestStorage: mock }));
vi.mock('./wallet', () => ({}));
vi.mock('./popup', () => mock);
// Exercise the real approval queue and listener. Leave the handler's storage
// and signing boundaries controllable without a device, network or browser.
vi.mock('./chains/solanaHandler', () => ({
  handleSolanaRequest: async (
    method: string,
    params: any[],
    info: any,
    _address: string,
    _wallet: any,
    approve: any,
  ) => {
    await mock.addEvent({ id: info.id });
    const result = await approve('solana:test', info, 'solana', method, params);
    if (result.success) return mock.sign();
    throw Error('Declined');
  },
}));

function pause() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => (release = resolve));
  return { pending, release };
}

function request(method = 'solana_signMessage') {
  const siteUrl = 'https://wallet-test.example';
  // The same tab may retry with the same id, origin, method and payload.
  const info = { id: '1', siteUrl, method, approvalGeneration: -1 };
  return handleWalletRequest(info, 'solana', method, [[1, 2, 3]], null, () => '');
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('chrome', {
    runtime: {
      getPlatformInfo: async () => ({}),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      sendMessage: vi.fn(),
    },
  });
  mock.getEventById.mockResolvedValue(null);
  mock.removeEventById.mockResolvedValue(undefined);
  mock.updateEventById.mockResolvedValue(true);
  mock.sign.mockResolvedValue('current');
});
afterEach(() => {
  cancelWalletApprovals();
  vi.unstubAllGlobals();
});

describe('wallet-scoped approvals', () => {
  it('drops a card saved after the switch without joining or removing the replacement request', async () => {
    const storage = pause();
    mock.addEvent.mockReturnValueOnce(storage.pending);
    const prior = request();
    const oldId = mock.addEvent.mock.calls[0][0].id;
    cancelWalletApprovals();
    const next = request();
    const duplicate = request();
    await vi.waitFor(() => expect(getPendingRequests()).toHaveLength(1));
    const [current] = getPendingRequests();
    expect(current.id).not.toBe(oldId);
    expect(current.id).not.toBe('1');
    storage.release();
    await expect(prior).rejects.toMatchObject({ code: 4100 });
    expect(mock.removeEventById).toHaveBeenCalledWith(oldId);
    expect(mock.openSidePanel).toHaveBeenCalledOnce();
    expect(mock.sign).not.toHaveBeenCalled();
    expect(decidePendingApproval(current.key, true)).toBe(true);
    await expect(Promise.all([next, duplicate])).resolves.toEqual(['current', 'current']);
    expect(mock.sign).toHaveBeenCalledOnce();
    expect(getPendingRequests()).toEqual([]);
  });

  it('rejects the old pending key immediately and detaches the old panel listener', async () => {
    const pending = request();
    await vi.waitFor(() => expect(getPendingRequests()).toHaveLength(1));
    const [old] = getPendingRequests();
    cancelWalletApprovals();
    expect(decidePendingApproval(old.key, true)).toBe(false);
    expect(chrome.runtime.onMessage.removeListener).toHaveBeenCalledOnce();
    await expect(pending).rejects.toMatchObject({ code: 4100 });
    expect(mock.sign).not.toHaveBeenCalled();
  });

  it('rejects a decision accepted just before the switch while its write is pending', async () => {
    const storage = pause();
    mock.updateEventById.mockReturnValueOnce(storage.pending);
    const pending = request();
    await vi.waitFor(() => expect(getPendingRequests()).toHaveLength(1));
    const [old] = getPendingRequests();
    expect(decidePendingApproval(old.key, true)).toBe(true);
    await vi.waitFor(() => expect(mock.updateEventById).toHaveBeenCalledOnce());
    cancelWalletApprovals();
    storage.release();
    await expect(pending).rejects.toMatchObject({ code: 4100 });
    expect(mock.removeEventById).toHaveBeenCalledWith(old.id);
    expect(mock.sign).not.toHaveBeenCalled();
  });

  it.each(['solana_signMessage', 'solana_signAndSendTransaction'])(
    'drops late signatures but preserves a submitted receipt for %s',
    async method => {
      mock.sign.mockImplementationOnce(async () => {
        cancelWalletApprovals();
        return 'late reply';
      });
      const pending = request(method);
      await vi.waitFor(() => expect(getPendingRequests()).toHaveLength(1));
      expect(decidePendingApproval(getPendingRequests()[0].key, true)).toBe(true);
      if (method === 'solana_signMessage') await expect(pending).rejects.toMatchObject({ code: 4100 });
      else await expect(pending).resolves.toBe('late reply');
    },
  );
});
