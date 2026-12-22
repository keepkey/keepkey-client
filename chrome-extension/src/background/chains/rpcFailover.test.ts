import { describe, it, expect, vi, beforeEach } from 'vitest';

// rpcFailover imports three workspace/sibling modules. Mock them so the unit
// under test runs in node without pulling the storage/polyfill chain. The
// `op` callback we pass into withRpcFailoverByNetworkId is fully under our
// control, so we drive success/failure per URL from the test itself.
const getBlockchainData = vi.fn();
const getChainInfo = vi.fn();
const getLastResortRpcs = vi.fn();
const providers: Record<string, object> = {};

vi.mock('@extension/storage', () => ({
  blockchainDataStorage: { getBlockchainData: (...a: unknown[]) => getBlockchainData(...a) },
}));
vi.mock('./registry', () => ({
  getChainInfo: (...a: unknown[]) => getChainInfo(...a),
  // makeStaticProvider just needs to return an identifiable stub; the test's
  // `op` receives (provider, url) and keys its behavior off `url`.
  makeStaticProvider: (url: string) => ({ __url: url, ...providers[url] }),
}));
vi.mock('./lastResortRpcs', () => ({
  getLastResortRpcs: (...a: unknown[]) => getLastResortRpcs(...a),
}));

import { withRpcFailoverByNetworkId, isTransientRpcError } from './rpcFailover';
import { checkDepositFunding } from '../swapDepositCheck';

describe('isTransientRpcError', () => {
  it('classifies rate-limit / throttle / 429 as transient', () => {
    expect(isTransientRpcError('rate limit exceeded')).toBe(true);
    expect(isTransientRpcError('Request throttled')).toBe(true);
    expect(isTransientRpcError('HTTP 429 Too Many Requests')).toBe(true);
  });

  it('classifies timeouts and connection resets as transient', () => {
    expect(isTransientRpcError('timeout of 5000ms exceeded')).toBe(true);
    expect(isTransientRpcError('ECONNRESET')).toBe(true);
    expect(isTransientRpcError('ETIMEDOUT')).toBe(true);
  });

  it('classifies 5xx server errors as transient', () => {
    expect(isTransientRpcError('Bad Gateway 502')).toBe(true);
    expect(isTransientRpcError('503 Service Unavailable')).toBe(true);
  });

  // Regression: written against Firefox/Node wording only, so a dead RPC
  // hard-threw on Chrome instead of failing over — and the resulting error
  // was mislabeled "KeepKey Vault is not running".
  it('classifies browser connection-level failures as transient', () => {
    expect(isTransientRpcError('Failed to fetch')).toBe(true);
    expect(isTransientRpcError('TypeError: Failed to fetch')).toBe(true);
    expect(isTransientRpcError('Load failed')).toBe(true);
    expect(isTransientRpcError('net::ERR_NAME_NOT_RESOLVED')).toBe(true);
    expect(isTransientRpcError('signal is aborted without reason')).toBe(true);
    expect(isTransientRpcError('NetworkError when attempting to fetch resource.')).toBe(true);
  });

  it('classifies method-rejection (Flashbots-style narrow RPCs) as transient', () => {
    expect(isTransientRpcError('rpc method is not whitelisted')).toBe(true);
    expect(isTransientRpcError('server response 403 Forbidden')).toBe(true);
    expect(isTransientRpcError('the method does not exist/is not available')).toBe(true);
  });

  it('treats definitive RPC errors (revert / invalid params) as NOT transient', () => {
    expect(isTransientRpcError('execution reverted')).toBe(false);
    expect(isTransientRpcError('invalid params')).toBe(false);
    expect(isTransientRpcError('nonce too low')).toBe(false);
  });
});

describe('withRpcFailoverByNetworkId', () => {
  // Use a fresh networkId + URLs per test so the module-level cooldown map
  // never bleeds between cases.
  beforeEach(() => {
    vi.clearAllMocks();
    getBlockchainData.mockResolvedValue(null);
    getChainInfo.mockResolvedValue(null);
    getLastResortRpcs.mockReturnValue([]);
  });

  it('returns the result from the first working URL', async () => {
    getChainInfo.mockResolvedValue({ rpcs: ['https://a.test/1', 'https://b.test/1'] });
    const op = vi.fn().mockResolvedValue('ok');
    const result = await withRpcFailoverByNetworkId('eip155:test1', op);
    expect(result).toBe('ok');
    expect(op).toHaveBeenCalledTimes(1);
  });

  it('fails over to the next URL on a transient error', async () => {
    getChainInfo.mockResolvedValue({ rpcs: ['https://a.test/2', 'https://b.test/2'] });
    const op = vi.fn(async (_p: unknown, url: string) => {
      if (url.includes('a.test')) throw new Error('rate limit exceeded');
      return 'second';
    });
    const result = await withRpcFailoverByNetworkId('eip155:test2', op);
    expect(result).toBe('second');
    expect(op).toHaveBeenCalledTimes(2);
  });

  it('does NOT fail over on a definitive error — it rethrows immediately', async () => {
    getChainInfo.mockResolvedValue({ rpcs: ['https://a.test/3', 'https://b.test/3'] });
    const op = vi.fn(async () => {
      throw new Error('execution reverted');
    });
    await expect(withRpcFailoverByNetworkId('eip155:test3', op)).rejects.toThrow(/reverted/);
    expect(op).toHaveBeenCalledTimes(1); // second URL never tried
  });

  it('throws after every candidate fails transiently', async () => {
    getChainInfo.mockResolvedValue({ rpcs: ['https://a.test/4', 'https://b.test/4'] });
    const op = vi.fn(async () => {
      throw new Error('503 server_error');
    });
    await expect(withRpcFailoverByNetworkId('eip155:test4', op)).rejects.toThrow();
    expect(op).toHaveBeenCalledTimes(2);
  });

  it('throws when there are no candidate URLs at all', async () => {
    const op = vi.fn();
    await expect(withRpcFailoverByNetworkId('eip155:test5', op)).rejects.toThrow(/No RPC URLs available/);
    expect(op).not.toHaveBeenCalled();
  });

  it('orders candidates custom-first, then pioneer, then last-resort, deduped', async () => {
    getBlockchainData.mockResolvedValue({ providers: ['https://custom.test', 'https://shared.test'] });
    getChainInfo.mockResolvedValue({ rpcs: ['https://shared.test', 'https://pioneer.test'] });
    getLastResortRpcs.mockReturnValue(['https://lastresort.test']);
    const seen: string[] = [];
    const op = vi.fn(async (_p: unknown, url: string) => {
      seen.push(url);
      throw new Error('timeout'); // force it to walk the whole list
    });
    await expect(withRpcFailoverByNetworkId('eip155:test6', op)).rejects.toThrow();
    expect(seen).toEqual([
      'https://custom.test',
      'https://shared.test', // deduped — appears once despite being in both lists
      'https://pioneer.test',
      'https://lastresort.test',
    ]);
  });
});

describe('swap deposit funding check', () => {
  const good = {
    send: async () => '0x1',
    getBalance: async () => 10n ** 18n,
    getTransactionCount: async () => 1,
    getFeeData: async () => ({ maxFeePerGas: 1n }),
  };
  const missing = async () => Promise.reject(new Error('missing response for request (code=BAD_DATA)'));
  it.each([
    ['drops part of a batch', { getBalance: missing }],
    ['has no fee data', { getFeeData: async () => ({ maxFeePerGas: null, gasPrice: null }) }],
    ['is on another chain', { send: async () => '0x2105' }],
  ])('tries the next server when the first %s', async (_name, bad) => {
    getBlockchainData.mockResolvedValue(null);
    getLastResortRpcs.mockReturnValue([]);
    getChainInfo.mockResolvedValue({ rpcs: ['https://bad-' + _name, 'https://good'] });
    providers['https://bad-' + _name] = { ...good, ...bad };
    providers['https://good'] = good;
    expect(await checkDepositFunding('0xsender', { value: '1' })).toBe('ok');
    getChainInfo.mockResolvedValue({ rpcs: ['https://bad-' + _name] });
    expect(await checkDepositFunding('0xsender', { value: '1' })).toBe('unavailable');
  });
});
