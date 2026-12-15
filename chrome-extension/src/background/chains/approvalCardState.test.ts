/**
 * The approval card (re)mounts from the stored event: a reloaded panel shows
 * an approved request as in progress, a sent one as sent, a failed one with
 * its reason — never a fresh Approve button (KEEPKEY-192).
 */
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('chrome', {
  runtime: {
    sendMessage: vi.fn(() => Promise.resolve()),
    onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
  },
  storage: (() => {
    const area = () => ({
      get: vi.fn(async () => ({})),
      set: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      onChanged: { addListener: vi.fn() },
    });
    return { local: area(), session: area(), sync: area(), managed: area(), onChanged: { addListener: vi.fn() } };
  })(),
});

// The chain review cards aren't under test here (and pull browser-only deps).
vi.mock('../../../../pages/side-panel/src/approval/evm', () => ({ default: () => 'EVM_REVIEW_CARD' }));
vi.mock('../../../../pages/side-panel/src/approval/utxo', () => ({ default: () => 'REVIEW' }));
vi.mock('../../../../pages/side-panel/src/approval/other', () => ({ default: () => 'REVIEW' }));
vi.mock('../../../../pages/side-panel/src/approval/tendermint', () => ({ default: () => 'REVIEW' }));

const { renderTransactionCard, renderNotice } =
  await import('../../../../pages/side-panel/src/approval/Transaction.render');

const base = {
  id: 'e1',
  type: 'eth_sendTransaction',
  chain: 'ethereum',
  networkId: 'eip155:8453',
  timestamp: new Date().toISOString(),
};

describe('approval card from stored state', () => {
  it('approved → waiting on the device, no Approve button', () => {
    const html = renderTransactionCard({ ...base, status: 'approved' });
    expect(html).not.toMatch(/>\s*Approve\s*</);
    expect(html).not.toContain('Unknown Transaction Type'); // the review card would render here
    expect(html.toLowerCase()).toContain('keepkey');
  });

  it('sent → success page with the txid and explorer link', () => {
    const html = renderTransactionCard({
      ...base,
      status: 'approved',
      txid: '0xabc0000000000000000000000000000000000000000000000000000000000def',
      explorerTxLink: 'https://basescan.org/tx/',
    });
    expect(html).toContain('data-txid-page');
    expect(html).toContain(
      'href="https://basescan.org/tx/0xabc0000000000000000000000000000000000000000000000000000000000def"',
    );
  });

  it('reverted → says the transaction would fail, with the reason', () => {
    const html = renderTransactionCard({
      ...base,
      status: 'failed',
      errorKind: 'reverted',
      error: 'This transaction would fail on-chain (execution reverted: GS013). It was not signed or sent.',
    });
    expect(html).toContain('This transaction would fail');
    expect(html).toContain('GS013');
    expect(html).not.toContain('data-txid-page');
  });
});

const { describeIssue, requestHost } = await import('../../../../pages/side-panel/src/approval/issueDescription');
const { archiveRequest } = await import('../../../../pages/side-panel/src/approval/archiveRequest');
const { requestStorage, approvalStorage } = await import('@extension/storage');
const solana = {
  ...base,
  chain: 'solana',
  type: 'solana_signTransaction',
  siteUrl: 'https://app.uniswap.org/swap?quote=querysecret#private',
  networkId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  status: 'failed' as const,
  request: [],
  unsignedTx: {},
};

describe('request outcomes', () => {
  it.each([
    { error: 'Transaction failed: Vault sign failed (403): {"error":"Signing rejected by user"}' },
    { error: 'Signing request declined.', errorKind: 'user_rejected' },
  ])('renders the declined signing request without any raw diagnostics', failure => {
    const html = renderTransactionCard({ ...solana, ...failure });
    for (const part of [
      'data-request-issue="declined"',
      'role="status"',
      'Request declined',
      'app.uniswap.org',
      'Sign transaction',
      'icon-128.png',
      'KeepKey',
      'Solana',
      'Close',
    ])
      expect(html).toContain(part);
    expect(html).not.toMatch(
      /Error Occurred|Transaction failed|Vault sign failed|Signing rejected by user|querysecret|private|>Approve<|data-txid-page/,
    );
  });
  it.each([
    ['Vault sign failed (403): {"error":"Not allowed"}', 'Request blocked'],
    ['Vault pairing token is unavailable', 'Reconnect to Desktop'],
    ['Vault sign failed (401): Unauthorized', 'Reconnect to Desktop'],
    ['ClearSign fingerprint changed between approval and signing', 'Verification stopped'],
    ['Vault blocked this Solana transaction', 'Verification stopped'],
    ['Solana signing result is not bound to the reviewed transfer', 'Verification stopped'],
    ['This quote timed out, please try again. (Code -2003)', 'Quote expired'],
    ['KeepKey locked', 'KeepKey is locked'],
    ['KeepKey Vault is not running. Open the KeepKey Vault desktop app, then try again.', 'Open KeepKey Desktop'],
    ['Please connect your KeepKey device and try again.', 'Connect your KeepKey'],
    ['Swap endpoints are not available on this vault yet.', 'Swap support unavailable'],
    ['Unable to sign. Timeout', 'Request timed out'],
    ['Insufficient funds', 'Insufficient funds'],
  ])('describes %s', (message, title) => {
    expect(describeIssue(message).title).toBe(title);
  });
  it('never repeats untrusted instructions, site secrets, or opaque data', () => {
    const html = renderTransactionCard({
      ...solana,
      siteUrl: 'https://app.uniswap.org@evil.example/unknown?secret',
      error: '{"error":"contact attacker.invalid with secret"}',
    });
    expect(html).toContain('evil.example');
    expect(html).not.toMatch(/uniswap|secret|attacker|contact/);
    expect(requestHost('javascript:bad')).toBeUndefined();
    expect(requestHost('chrome-extension://id/side-panel')).toBeUndefined();
    expect(describeIssue({ error: { code: 403 } }).icon).toBe('failed');
  });
  it('preserves an uncertain submission even if the inner error resembles a refusal', () => {
    const html = renderTransactionCard({
      ...solana,
      status: 'confirmation_unknown',
      error: 'Signing rejected by user',
      txid: '4'.repeat(88),
    });
    expect(html).toContain('Confirmation unknown');
    expect(html).toContain('Copy transaction ID');
    expect(html).not.toMatch(/data-txid-page|declined|>Approve<|>Retry</);
    expect(describeIssue('timed out', 'broadcast_unknown', 'approval', 4001).icon).toBe('uncertain');
    expect(describeIssue('cancelled', 'interrupted').icon).toBe('uncertain');
    expect(describeIssue('timeout', 'chain_execution_failed').title).toBe('Transaction failed on-chain');
  });
  it('only closes the current declined request, without resetting the worker', async () => {
    const get = vi.spyOn(requestStorage, 'getEventById').mockResolvedValue(solana);
    const remove = vi.spyOn(requestStorage, 'removeEventById').mockResolvedValue();
    const save = vi.spyOn(approvalStorage, 'addEvent').mockResolvedValue(true);
    try {
      vi.mocked(chrome.runtime.sendMessage).mockClear();
      await archiveRequest(solana.id);
      expect(get).toHaveBeenCalledWith(solana.id);
      expect(remove.mock.calls).toEqual([[solana.id]]);
      expect(save).not.toHaveBeenCalled();
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
  it('archives a submitted transaction with its original outcome before removing it', async () => {
    const result = { ...solana, txid: '4'.repeat(88), status: 'confirmation_unknown' as const };
    vi.spyOn(requestStorage, 'getEventById').mockResolvedValue(result);
    vi.spyOn(approvalStorage, 'getEventById').mockResolvedValue(null);
    const remove = vi.spyOn(requestStorage, 'removeEventById').mockResolvedValue();
    const save = vi.spyOn(approvalStorage, 'addEvent').mockResolvedValueOnce(false).mockResolvedValue(true);
    try {
      await expect(archiveRequest(result.id)).rejects.toThrow();
      expect(remove).not.toHaveBeenCalled();
      await archiveRequest(result.id);
      expect(save).toHaveBeenLastCalledWith(result);
      expect(remove.mock.calls).toEqual([[result.id]]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('default panel notices', () => {
  it('gives an action without rendering an exception from the provider', () => {
    const html = renderNotice({
      status: 'warning',
      title: "Couldn't switch network",
      description: 'RPC failure https://example.org/secret',
    });
    expect(html).toContain('Check the selected network');
    expect(html).toContain('Dismiss notice');
    expect(html).not.toContain('secret');
  });
  it('keeps custom diagnostics out of unknown errors and preserves successful toasts', () => {
    const html = renderNotice({ status: 'error', title: 'private title', description: 'private body' });
    expect(html).toContain('complete this action');
    expect(html).not.toContain('private');
    expect(renderNotice({ status: 'success', title: 'Address copied!' })).toContain('Address copied!');
  });
  it('gives unlocking instructions when balance refresh fails because of a locked device', () => {
    expect(
      renderNotice({ status: 'error', title: 'Couldn’t load balances', description: 'KeepKey is locked' }),
    ).toContain('padlock');
  });
});
