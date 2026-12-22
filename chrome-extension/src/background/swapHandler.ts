import { VAULT_LOCKED_MESSAGE } from './vaultDeviceAccess';
import { SIGNING_TIMEOUT_MS } from '../signingTimeouts';
import { withServiceWorkerKeepAlive } from './keepAlive';
import { getSolanaTwoStepSupport } from './chains/solanaTwoStepApi';
import { canRequestSolanaSwapReview } from '../../../packages/shared/lib/utils/solanaSwap';
import { base58 } from '@scure/base';
import { parseEther } from 'ethers';
import { checkDepositFunding, checkSwapDeposit } from './swapDepositCheck';
/**
 * swapHandler — background bridge for the side-panel's native swap UI.
 *
 * The side panel composes the whole swap flow itself (quote → review →
 * submitted) and reaches vault's HEADLESS swap REST through here. Mirrors the
 * authenticated direct-fetch pattern used by solanaHandler/tonHandler/tronHandler
 * (Bearer key off the paired SDK client; long timeout on device-interactive ops).
 *
 * Vault endpoints (see docs/HANDOFF_bex_swap_headless_endpoints.md in the vault repo):
 *   GET  /api/v2/swap/assets        → SwapAsset[]   (firmware-filtered)
 *   POST /api/v2/swap/quote         → SwapQuote
 *   POST /api/v2/swap/execute       → SwapResult    (signs on the device)
 *   GET  /api/v1/swaps/:txid        → SwapHistoryRecord (tracking)
 *
 * NOTE: the headless quote/execute endpoints may not be live yet — every call
 * returns a structured { ok, status, error } so the UI degrades gracefully on
 * 404/503 (not wired) and 401 (re-pair) instead of crashing. No mocking.
 */
import * as wallet from './wallet';
import { keepKeyApiKeyStorage } from '@extension/storage';

const VAULT_URL = 'http://localhost:1646';

// Vault 1.7.8 replaces an unsigned EVM deposit with balance minus gas when the
// two exceed the balance, even for a fixed order. Unless Desktop guarantees the
// amount, `fundedBy` names the mainnet account to check before execution.
// Keep this attached to the actual quote, never an execute flag.
const exactDeposits = new Map<string, { binding: string; expires: number; fundedBy?: string }>();
const nativeDeposit = (caip: string, relay: any) =>
  /^eip155:\d+\/(?:slip44|native):/i.test(caip) && !!relay?.isDepositChannel;
const depositBinding = (p: any, relay: any) =>
  JSON.stringify([
    p.fromCaip,
    p.toCaip,
    p.fromEvmAddressIndex ?? 0,
    p.amount,
    !!p.isMax,
    relay.chainId,
    relay.to,
    relay.value,
    relay.gasLimit,
    relay.maxFeePerGas,
  ]);

function authorizeDeposit(p: any, quote: any, fromAddress: string): SwapResponse | undefined {
  const relay = quote?.relayTx;
  if (!nativeDeposit(p.fromCaip, relay)) return;
  const id = quote.quoteId;
  exactDeposits.delete(id);
  const signed = [quote.oneClickReview, quote.nearOrderReview].some(
    review => review && typeof review === 'object' && !Array.isArray(review) && Object.keys(review).length > 0,
  );
  const guaranteed = quote.exactEvmDepositValue === true || signed;
  // ponytail: mainnet only, other chains need their own gas limits and floors.
  if (!guaranteed && !(/^eip155:1\//i.test(p.fromCaip) && (relay.chainId == null || relay.chainId === 1)))
    return { ok: false, status: 409, error: 'Desktop cannot guarantee the quoted deposit amount.' };
  if (
    typeof id !== 'string' ||
    !id ||
    !Number.isSafeInteger(quote.quoteExpiresAt) ||
    quote.quoteExpiresAt <= Date.now()
  )
    return { ok: false, status: 409, error: 'Swap quote expired.' };
  try {
    const amount = parseEther(p.amount);
    if (
      p.isMax ||
      amount <= 0n ||
      typeof relay.value !== 'string' ||
      !/^(?:\d{1,78}|0x[0-9a-f]{1,64})$/i.test(relay.value) ||
      BigInt(relay.value) !== amount ||
      (quote.netFromAmount != null && parseEther(quote.netFromAmount) !== amount) ||
      (quote.minAmountIn != null && parseEther(quote.minAmountIn) > amount)
    )
      throw Error('Deposit mismatch');
  } catch {
    return { ok: false, status: 409, error: 'The quoted deposit differs from the requested amount.' };
  }
  for (const [key, entry] of exactDeposits)
    if (entry.expires <= Date.now() || exactDeposits.size >= 32) exactDeposits.delete(key);
  exactDeposits.set(id, {
    binding: depositBinding(p, relay),
    expires: quote.quoteExpiresAt,
    ...(!guaranteed && { fundedBy: fromAddress }),
  });
  return undefined;
}

export interface SwapResponse {
  ok: boolean;
  status: number;
  data?: any;
  error?: string;
  kind?: 'broadcast_unknown' | 'user_rejected' | 'insufficient_swap_balance';
}

const submissionUnknown = (status: number): SwapResponse => ({
  ok: false,
  status,
  kind: 'broadcast_unknown',
  error: 'Desktop did not confirm submission. Check swap history before starting another swap.',
});

// These Desktop 503s are returned before the execution callback is invoked.
const unavailableBeforeExecution = new Set([
  'Headless swap not wired',
  'Local Solana swap review unavailable',
  'Solana swap review unavailable',
]);

// Desktop 1.7.8 throws this exact refusal in buildRelaySwapTx, before signing.
// Other 502s, including broadcast failures, use the same JSON envelope.
const displayedEth = String.raw`((?:0|[1-9]\d{0,59})(?:\.\d{0,5}[1-9])?)`;
const relayBalanceRefusal = new RegExp(
  String.raw`^Insufficient ETH for Relay transaction: need ${displayedEth} ` +
    String.raw`\(${displayedEth} value \+ ${displayedEth} gas\), have ${displayedEth}\. ` +
    String.raw`If you used MAX, your balance may have changed — go back and re-enter MAX with your current balance\.$`,
);

function isEthBalanceRefusal(body: Record<string, unknown> | undefined, valueWei?: string): boolean {
  if (typeof valueWei !== 'string' || !/^(?:\d{1,78}|0x[0-9a-fA-F]{1,64})$/.test(valueWei)) return false;
  if (body?.error !== 'Swap API error' || typeof body.details !== 'string' || Object.keys(body).length !== 2)
    return false;
  const match = relayBalanceRefusal.exec(body.details);
  if (!match) return false;
  // Desktop truncates each amount to six places independently. The displayed
  // total can therefore exceed the displayed sum by one unit at most.
  const [need, value, gas, have] = match.slice(1).map(amount => {
    const [whole, fraction = ''] = amount.split('.');
    return BigInt(whole + fraction.padEnd(6, '0'));
  });
  const wei = BigInt(valueWei);
  const unit = 10n ** 12n;
  if (wei === 0n || value !== wei / unit || have > need) return false;
  return need === value + gas || (wei % unit !== 0n && need === value + gas + 1n);
}

function isSolanaTxid(value: unknown): boolean {
  if (typeof value !== 'string' || value.length < 64 || value.length > 88) return false;
  try {
    const signature = base58.decode(value);
    return signature.length === 64 && signature.some(Boolean);
  } catch {
    return false;
  }
}

// Resolve the Bearer key the same way wallet.init does: prefer the live SDK
// client, fall back to the persisted key. The persisted key survives across
// service-worker restarts where the in-memory SDK may not be ready yet, so a
// paired vault no longer looks "not connected" just because of init timing.
async function getApiKey(): Promise<string | null> {
  try {
    const key = wallet.getSdk?.()?.getClient?.()?.getApiKey?.();
    if (key) return key;
  } catch {
    /* SDK not initialized — fall through to the stored key */
  }
  try {
    return (await keepKeyApiKeyStorage.getApiKey()) || null;
  } catch {
    return null;
  }
}

async function vaultFetch(
  path: string,
  init: RequestInit,
  timeoutMs = 30_000,
  nativeEthValueWei?: string,
): Promise<SwapResponse> {
  const executing = path.startsWith('/api/v2/swap/execute');
  const apiKey = await getApiKey();
  if (!apiKey) {
    return { ok: false, status: 0, error: 'Vault not connected — pair your KeepKey first.' };
  }
  let resp: Response;
  try {
    resp = await fetch(`${VAULT_URL}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...(init.headers || {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e: any) {
    // Losing the response after handing Desktop an execution request is
    // different from failing a capability check or a read-only request.
    if (executing) return submissionUnknown(0);
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      return { ok: false, status: 0, error: 'Vault request timed out.' };
    }
    return { ok: false, status: 0, error: `Vault connection failed: ${e?.message || e}` };
  }
  const text = await resp.text().catch(() => '');
  let body: any = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!resp.ok) {
    if (path === '/api/v2/swap/execute' && resp.status === 502 && isEthBalanceRefusal(body, nativeEthValueWei)) {
      return {
        ok: false,
        status: 502,
        kind: 'insufficient_swap_balance',
        error: 'Not enough ETH for the swap and network fee. Reduce the amount and get a new quote.',
      };
    }
    // Desktop also wraps broadcast errors as 502 Swap API error. A timeout
    // or server failure cannot establish that the provider never submitted.
    if (
      executing &&
      (resp.status === 408 || resp.status >= 500) &&
      !(resp.status === 503 && unavailableBeforeExecution.has(body?.error))
    ) {
      return submissionUnknown(resp.status);
    }
    const error =
      resp.status === 423
        ? VAULT_LOCKED_MESSAGE
        : resp.status === 401
          ? 'Pairing expired — reconnect your KeepKey.'
          : resp.status === 404 || resp.status === 503
            ? 'Swap endpoints are not available on this vault yet.'
            : body?.error === 'Swap API error' && typeof body?.details === 'string' && body.details.trim()
              ? body.details
              : body?.error || `Vault error (${resp.status})`;
    return { ok: false, status: resp.status, error };
  }
  // vault wraps payloads as { data: ... } on /api/v2/swap/* and { entries }/record on /api/v1/swaps
  return { ok: true, status: resp.status, data: body?.data !== undefined ? body.data : body };
}

/**
 * Resolve a usable address for a CAIP-19 asset from device-owned data.
 * 1. exact balance row (a token's CAIP carries its own holding address);
 * 2. first loaded pubkey for the asset's chain (CAIP-2 prefix).
 * Returns undefined when the wallet has nothing for that chain.
 */
export function resolveAddress(caip: string | undefined, cachedBalances: any[]): string | undefined {
  if (!caip) return undefined;
  const row = cachedBalances.find((b: any) => b?.caip === caip && b?.address);
  if (row?.address) return row.address;
  const networkId = caip.split('/')[0];
  return wallet.getAddressForNetwork(networkId);
}

/**
 * Single entry point dispatched from the background message router.
 * message = { type:'SWAP_REQUEST', action:'assets'|'quote'|'execute'|'status', ... }
 */
export async function handleSwapMessage(message: any, cachedBalances: any[]): Promise<SwapResponse> {
  switch (message?.action) {
    case 'assets':
      return vaultFetch('/api/v2/swap/assets', { method: 'GET' });

    case 'quote': {
      const p = message.params || {};
      // vault's /quote dereferences fromAddress/toAddress directly, so the BEX
      // must supply them. We hold device-derived addresses already: prefer the
      // exact balance row (covers tokens), then the first pubkey for the chain.
      const fromAddress = p.fromAddress || resolveAddress(p.fromCaip, cachedBalances);
      const toAddress = p.toAddress || resolveAddress(p.toCaip, cachedBalances);
      if (!fromAddress) {
        return {
          ok: false,
          status: 0,
          error: `No address available for ${p.fromCaip} — open that chain in the wallet first.`,
        };
      }
      if (!toAddress) {
        return {
          ok: false,
          status: 0,
          error: `No receive address for ${p.toCaip} — add that chain to your wallet first.`,
        };
      }
      const foreground = message.foreground === true && p.isMax === true;
      const quoteRequest: RequestInit = {
        method: 'POST',
        headers: { 'X-KeepKey-Device-Access': foreground ? 'foreground' : 'cached' },
        body: JSON.stringify({
          fromCaip: p.fromCaip,
          toCaip: p.toCaip,
          amount: p.amount,
          slippageBps: p.slippageBps,
          ...(p.isMax === true ? { isMax: true } : {}),
          ...(p.fromEvmAddressIndex != null ? { fromEvmAddressIndex: p.fromEvmAddressIndex } : {}),
          feeLevel: p.feeLevel,
          fromAddress,
          toAddress,
        }),
      };
      const request = () => vaultFetch('/api/v2/swap/quote', quoteRequest, foreground ? SIGNING_TIMEOUT_MS : 30_000);
      const result = await (foreground ? withServiceWorkerKeepAlive(request) : request());
      if (!result.ok) return result;
      return authorizeDeposit(p, result.data, fromAddress) ?? result;
    }

    case 'execute':
      return withServiceWorkerKeepAlive(async () => {
        const params = message.params || {};
        if (nativeDeposit(params.fromCaip, params.relayTx)) {
          const checked = exactDeposits.get(params.quoteId);
          exactDeposits.delete(params.quoteId);
          if (!checked || Date.now() >= checked.expires || checked.binding !== depositBinding(params, params.relayTx))
            return { ok: false, status: 409, error: 'Swap quote expired. Review a fresh quote.' };
          if (checked.fundedBy) {
            const funding = await checkDepositFunding(checked.fundedBy, params.relayTx);
            if (funding === 'insufficient')
              return {
                ok: false,
                status: 409,
                kind: 'insufficient_swap_balance',
                error: 'Not enough ETH for the swap and network fee. Reduce the amount and get a new quote.',
              };
            if (funding !== 'ok')
              return {
                ok: false,
                status: 409,
                error:
                  funding === 'pending'
                    ? 'Swap not started: another transaction is pending.'
                    : 'Swap not started: the ETH balance could not be checked.',
              };
            if (Date.now() >= checked.expires)
              return { ok: false, status: 409, error: 'Swap quote expired. Review a fresh quote.' };
          }
        }
        let twoStep = false;
        if (canRequestSolanaSwapReview(params)) {
          try {
            twoStep = await getSolanaTwoStepSupport();
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error instanceof Error ? error.message : 'Could not check Solana signing support.',
            };
          }
        }
        const nativeEthValueWei =
          params.fromChainId === 'ethereum' &&
          params.fromCaip === 'eip155:1/slip44:60' &&
          params.relayTx?.chainId === 1 &&
          !params.isMax
            ? params.relayTx.value
            : undefined;
        // A lost reply may follow a completed submission. Never redirect,
        // repeat, or downgrade an execution request after choosing a route.
        const result = await vaultFetch(
          twoStep ? '/api/v2/swap/execute-solana-two-step' : '/api/v2/swap/execute',
          { method: 'POST', body: JSON.stringify(params), redirect: 'error' },
          SIGNING_TIMEOUT_MS,
          nativeEthValueWei,
        );
        const txid = result.data?.txid;
        if (
          (result.ok && (typeof txid !== 'string' || !txid.trim() || (twoStep && !isSolanaTxid(txid)))) ||
          (typeof result.error === 'string' && result.error.startsWith('Solana submission could not be confirmed.'))
        ) {
          return submissionUnknown(result.status);
        }
        if (
          result.status === 403 &&
          (result.error === 'Signing rejected by user' || result.error === 'User cancelled signing on device')
        ) {
          return { ...result, kind: 'user_rejected' };
        }
        return result;
      });

    case 'status': {
      const result = await vaultFetch(
        `/api/v1/swaps/${encodeURIComponent(message.txid)}?refresh=true${message.rescan === true ? '&rescan=true' : ''}`,
        { method: 'GET', cache: 'no-store' },
      );
      if (result.ok && result.data && typeof result.data === 'object') {
        delete result.data.verifiedDepositAmount;
        if (message.rescan === true)
          result.data.verifiedDepositAmount = await checkSwapDeposit(result.data, message.txid);
      }
      return result;
    }

    case 'history': {
      // Swap history from vault's tracker DB (per device+wallet scope).
      // Optional filters: status, limit, offset. Returns { entries, count }.
      const p = message.params || {};
      const qs = new URLSearchParams();
      if (p.status) qs.set('status', String(p.status));
      if (p.limit != null) qs.set('limit', String(p.limit));
      if (p.offset != null) qs.set('offset', String(p.offset));
      const q = qs.toString();
      const result = await vaultFetch(`/api/v1/swaps${q ? `?${q}` : ''}`, { method: 'GET' });
      if (Array.isArray(result.data?.entries)) {
        for (const row of result.data.entries) if (row && typeof row === 'object') delete row.verifiedDepositAmount;
      }
      return result;
    }

    default:
      return { ok: false, status: 0, error: `Unknown swap action: ${message?.action}` };
  }
}
