// Swap — orchestrates the native side-panel swap flow against vault's headless
// swap REST (via the background SWAP_REQUEST bridge). Owns asset list, from/to,
// amount, debounced quote, execute, and submitted-status polling. The visual is
// a faithful port of the BEX design (SwapScreen + SwapProgress).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '@chakra-ui/react';
import { T, SWAP_KEYFRAMES, colorForSymbol } from './theme';
import type { SwapAsset, UiAsset, SwapQuote, SwapHistoryRecord, SwapTrackingStatus } from './types';
import { swapExecutionParams } from './swapExecution';
import { ETH_CAIP, ethSwapAmounts, fetchEthFunding, type EthFunding } from './swapFunding';
import type { AssetSelection } from '../components/addressDisplay';
import type { BalanceRow } from '../components/portfolio';
import { canRequestSolanaSwapReview } from '../../../../packages/shared/lib/utils/solanaSwap';
import { parseAccountIndex } from '@extension/shared';
import {
  fetchSwapAssets,
  fetchSwapQuote,
  executeSwap,
  fetchSwapStatus,
  fetchSwapHistory,
  type SwapExecutionError,
} from './swapApi';
import { RequestNotice } from '../approval/RequestIssue';
import { SwapScreen } from './SwapScreen';
import { SwapReview } from './SwapReview';
import { SwapHistory } from './SwapHistory';
import { SwapProgress } from './SwapProgress';
import { AssetPicker } from './AssetPicker';
import { PrimaryBtn } from './ui';
import { SpinningDevice } from '../components/SpinningDevice';
import { Icon, I } from './icons';

const toUi = (a: SwapAsset): UiAsset => ({ ...a, color: colorForSymbol(a.symbol) });

// Default "to" asset when swapping from a given chain — BTC-like default to ETH,
// everything else to BTC. Ported verbatim from vault SwapDialog's DEFAULT_OUTPUT.
const DEFAULT_OUTPUT: Record<string, string> = {
  bitcoin: 'ETH.ETH',
  ethereum: 'BTC.BTC',
  litecoin: 'BTC.BTC',
  dogecoin: 'BTC.BTC',
  bitcoincash: 'BTC.BTC',
  dash: 'BTC.BTC',
  zcash: 'ETH.ETH',
  cosmos: 'ETH.ETH',
  thorchain: 'ETH.ETH',
  mayachain: 'ETH.ETH',
  avalanche: 'ETH.ETH',
  bsc: 'ETH.ETH',
  base: 'ETH.ETH',
  arbitrum: 'ETH.ETH',
  optimism: 'ETH.ETH',
  polygon: 'ETH.ETH',
  ripple: 'ETH.ETH',
  solana: 'ETH.ETH',
  tron: 'ETH.ETH',
  ton: 'ETH.ETH',
};

type Screen = 'loading' | 'load-error' | 'input' | 'review' | 'history' | 'checking' | 'submitting' | 'submitted';

const isTerminal = (s?: SwapTrackingStatus) => s === 'completed' || s === 'failed' || s === 'refunded';

async function refreshPortfolio() {
  try {
    await chrome.runtime.sendMessage({ type: 'REFRESH_ALL_BALANCES' });
  } catch {
    // A portfolio refresh cannot change the outcome of a submitted swap.
  }
}

export function Swap({
  onClose,
  initialFrom,
  balances,
  balancesLoading,
}: {
  onClose: () => void;
  initialFrom: AssetSelection | null;
  balances: BalanceRow[];
  balancesLoading: boolean;
}) {
  const initialFromCaip = initialFrom?.caip;
  const [screen, setScreen] = useState<Screen>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [assets, setAssets] = useState<UiAsset[]>([]);
  const [pending, setPending] = useState<SwapHistoryRecord | null>(null);
  const [ethFunding, setEthFunding] = useState<EthFunding | null>(null);
  const [fundingError, setFundingError] = useState(false);
  const [fundingRevision, setFundingRevision] = useState(0);

  const [from, setFrom] = useState<UiAsset | null>(null);
  const [to, setTo] = useState<UiAsset | null>(null);
  const [amount, setAmount] = useState('');
  const [pickerSide, setPickerSide] = useState<'from' | 'to' | null>(null);

  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [quoteReload, setQuoteReload] = useState(0);
  const [execError, setExecError] = useState<SwapExecutionError | null>(null);
  const [txid, setTxid] = useState('');
  const [submittedFrom, setSubmittedFrom] = useState<UiAsset | null>(null);
  const [submittedTo, setSubmittedTo] = useState<UiAsset | null>(null);
  const [submittedAmount, setSubmittedAmount] = useState('');
  const [submittedAt, setSubmittedAt] = useState<number | undefined>();
  const [status, setStatus] = useState<SwapHistoryRecord | null>(null);
  const [statusChecking, setStatusChecking] = useState(false);
  const [statusCheckedAt, setStatusCheckedAt] = useState<number | null>(null);
  const [statusIssue, setStatusIssue] = useState<{ hint?: string; error?: string } | null>(null);
  const statusGeneration = useRef(0);
  const [sseLive, setSseLive] = useState(false);

  const quoteSeq = useRef(0);
  // Latest status in a ref so the poll interval can read it without re-subscribing
  // (depending on `status` would tear down + rebuild the interval every tick).
  const statusRef = useRef<SwapHistoryRecord | null>(status);
  statusRef.current = status;
  const [reloadTick, setReloadTick] = useState(0);

  // Use the parent portfolio's live wallet snapshot instead of keeping the
  // balance from the first time this drawer opened.
  useEffect(() => {
    let cancelled = false;
    setScreen('loading');
    setLoadError(null);
    (async () => {
      try {
        const list = await fetchSwapAssets();
        if (cancelled) return;
        setAssets(list.map(toUi));
        // Default from/to are chosen in a separate effect once balances land
        // (we can't swap from an asset the user doesn't own).
        setScreen('input');
      } catch (e: any) {
        if (!cancelled) {
          setLoadError(e?.message || 'Could not load swap assets');
          setScreen('load-error');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  useEffect(() => {
    if (screen !== 'input') return;
    let current = true;
    void fetchSwapHistory({ limit: 20 })
      .then(rows => {
        if (current) setPending(rows.find(row => row.txid && !isTerminal(row.status)) ?? null);
      })
      .catch(() => {
        /* Missing history is not proof a previous submission failed. */
      });
    return () => {
      current = false;
    };
  }, [screen]);

  // swap-asset caip → held amount + USD. Drives the FROM picker's "only what you
  // own" filter and per-row balance display. Keyed by the swap asset's caip so
  // AssetPicker can look it up directly.
  //
  // Native balances (esp. UTXO like BTC) often arrive from Pioneer with an EMPTY
  // caip — only `networkId` is set — so a pure caip match misses them. We index
  // balances by caip AND by networkId (for native rows), then resolve each swap
  // asset by caip first, falling back to its chain's native balance.
  const balanceByCaip = useMemo(() => {
    const byCaip = new Map<string, { amount: number; usd: number }>();
    const nativeByNet = new Map<string, { amount: number; usd: number }>();
    const accumulate = (m: Map<string, { amount: number; usd: number }>, key: string, amt: number, usd: number) => {
      const prev = m.get(key);
      m.set(key, {
        amount: (prev?.amount ?? 0) + (Number.isFinite(amt) ? amt : 0),
        usd: (prev?.usd ?? 0) + (Number.isFinite(usd) ? usd : 0),
      });
    };
    for (const b of balances) {
      const amt = Number(b.balance ?? b.amount ?? 0);
      const usd = Number(b.valueUsd ?? 0);
      // Normalize CAIP keys (EVM token contracts arrive checksummed or
      // lowercased depending on source) so a token asset matches its balance.
      if (b?.caip) accumulate(byCaip, b.caip.startsWith('eip155:') ? b.caip.toLowerCase() : b.caip, amt, usd);
      // Native rows (isNative true, or a row with a networkId but no caip) key by chain.
      const net: string = b?.networkId || (b?.caip ? String(b.caip).split('/')[0] : '');
      if (net && (b?.isNative ?? !b?.caip)) accumulate(nativeByNet, net, amt, usd);
    }
    const out = new Map<string, { amount: number; usd: number }>();
    for (const a of assets) {
      if (!a.caip) continue;
      let bal = byCaip.get(a.caip.startsWith('eip155:') ? a.caip.toLowerCase() : a.caip);
      if (!bal) {
        // Native iff the CAIP is a native asset path — NOT merely "has no
        // contractAddress field" (token assets may omit it), which would let a
        // token wrongly inherit its chain's native balance and look swappable.
        const isNative = a.caip.includes('/slip44:') || a.caip.includes('/native:');
        if (isNative) bal = nativeByNet.get(a.caip.split('/')[0]);
      }
      if (bal && bal.amount > 0) out.set(a.caip, bal);
    }
    return out;
  }, [balances, assets]);

  // Pick the default from/to pair once assets + balances are ready. From = the
  // highest-value held asset; To = DEFAULT_OUTPUT for that chain (fallback BTC).
  // Guarded so it never overrides a user's pick.
  useEffect(() => {
    if (from || to || assets.length === 0 || balancesLoading) return;
    const held = assets
      .filter(a => a.caip && (balanceByCaip.get(a.caip)?.amount ?? 0) > 0)
      .sort((a, b) => (balanceByCaip.get(b.caip!)?.usd ?? 0) - (balanceByCaip.get(a.caip!)?.usd ?? 0));
    // When launched from an asset's page, preselect that asset as "from" if held;
    // otherwise fall back to the highest-value holding.
    const preset = initialFromCaip ? held.find(a => a.caip === initialFromCaip) : undefined;
    const defFrom = preset || held[0] || null;
    if (!defFrom) return; // empty wallet — picker will show the empty state
    const wantOut = DEFAULT_OUTPUT[defFrom.chainId];
    const defTo =
      (wantOut && assets.find(a => a.asset === wantOut && a.caip !== defFrom.caip)) ||
      assets.find(a => a.symbol === 'BTC' && a.caip !== defFrom.caip) ||
      assets.find(a => a.caip !== defFrom.caip) ||
      null;
    setFrom(defFrom);
    setTo(defTo);
  }, [assets, balanceByCaip, balancesLoading, from, to, initialFromCaip]);

  const nativeEth = from?.caip === ETH_CAIP;
  const ethSelection = initialFrom?.networkId === 'eip155:1' ? initialFrom : null;
  const ethIndex = parseAccountIndex(ethSelection?.note, ethSelection?.accountIndex);
  const ethAddress = ethSelection?.address;
  useEffect(() => {
    let current = true;
    setEthFunding(null);
    setFundingError(false);
    if (!nativeEth) return;
    void fetchEthFunding(ethIndex, ethAddress).then(funding => {
      if (!current) return;
      setEthFunding(funding);
      setFundingError(!funding);
    });
    return () => {
      current = false;
    };
  }, [nativeEth, ethIndex, ethAddress, fundingRevision]);

  const source = nativeEth ? ethFunding : null;
  const ethAmounts = source && ethSwapAmounts(source, amount);
  const blocked = nativeEth && (!source || !!ethAmounts?.tooHigh || !!ethAmounts?.invalid);
  const fromBalance = nativeEth
    ? source
      ? Number(source.balance)
      : undefined
    : balanceByCaip.get(from?.caip ?? '')?.amount;
  const refreshFunding = () => {
    setEthFunding(null);
    setFundingError(false);
    setFundingRevision(n => n + 1);
  };
  const edit = () => {
    if (execError?.kind !== 'broadcast_unknown') setExecError(null);
    setQuote(null);
    setQuoteReload(t => t + 1);
  };

  // Debounced quote whenever from/to/amount change.
  useEffect(() => {
    const seq = ++quoteSeq.current;
    if (!from?.caip || !to?.caip) return;
    const amt = parseFloat(amount);
    if (blocked || execError || !Number.isFinite(amt) || amt <= 0) {
      setQuote(null);
      setQuoteError(null);
      setQuoteLoading(false);
      return;
    }
    setQuoteLoading(true);
    setQuoteError(null);
    const handle = setTimeout(async () => {
      try {
        const q = await fetchSwapQuote({
          fromCaip: from.caip!,
          toCaip: to.caip!,
          amount,
          ...(source && { fromAddress: source.address, fromEvmAddressIndex: source.accountIndex }),
          slippageBps: 300,
        });
        if (seq !== quoteSeq.current) return;
        if (!q?.expectedOutput || !Number.isFinite(Number(q.expectedOutput)) || Number(q.expectedOutput) <= 0)
          throw Error('Invalid swap quote');
        setQuote({ ...q, fromEvmAddressIndex: source?.accountIndex });
        setQuoteLoading(false);
      } catch (e: any) {
        if (seq !== quoteSeq.current) return;
        setQuote(null);
        setQuoteError(e?.message || 'No quote available');
        setQuoteLoading(false);
      }
    }, 600);
    return () => clearTimeout(handle);
  }, [from, to, amount, quoteReload, blocked, source, execError]);

  const flip = () => {
    setFrom(to);
    setTo(from);
    edit();
  };

  const pickAsset = (a: UiAsset) => {
    if (pickerSide === 'from') {
      if (to && a.caip === to.caip) setTo(from);
      setFrom(a);
    } else if (pickerSide === 'to') {
      if (from && a.caip === from.caip) setFrom(to);
      setTo(a);
    }
    edit();
    setPickerSide(null);
  };

  // Check the lease at both clicks. Desktop still enforces its own deadline.
  const expired = () => {
    if (quote?.quoteExpiresAt == null || quote.quoteExpiresAt > Date.now()) return false;
    setQuote(null);
    setQuoteError('Swap quote expired');
    setScreen('input');
    return true;
  };

  // "Review Swap" → confirmation stage (no device interaction yet).
  const goToReview = () => {
    if (!from || !to || !quote || blocked || quoteLoading || execError || expired()) return;
    setExecError(null);
    setScreen('review');
  };

  // Confirm on the review screen → headless execute (drives the device to sign).
  const executing = useRef(false);
  const preflight = useRef(0);
  useEffect(
    () => () => {
      preflight.current++;
    },
    [ethAddress, ethIndex],
  );
  const confirm = async () => {
    if (!from || !to || !quote || blocked || execError || executing.current || expired()) return;
    executing.current = true;
    try {
      if (source) {
        const id = ++preflight.current;
        setScreen('checking');
        const current = await fetchEthFunding(source.accountIndex, source.address);
        if (id !== preflight.current) return;
        if (!current || ethSwapAmounts(current, amount).tooHigh) {
          setQuote(null);
          setEthFunding(current);
          setFundingError(!current);
          setScreen('input');
          return;
        }
        if (expired()) return;
      }
      setSubmittedFrom(from);
      setSubmittedTo(to);
      setSubmittedAmount(amount);
      setScreen('submitting');
      const params = swapExecutionParams(from, to, amount, quote);
      const result = await executeSwap(params);
      setSubmittedAt(Date.now());
      setTxid(result.txid);
      setStatus(null);
      setScreen('submitted');
      void refreshPortfolio();
    } catch (e) {
      // A failed or lost reply may already have consumed the quote.
      // A future attempt must start with a new quote and review.
      setQuote(null);
      setExecError(e instanceof Error ? e : new Error('Swap failed'));
      if (nativeEth) refreshFunding();
      setScreen('input');
    } finally {
      executing.current = false;
    }
  };

  // Fetch the tracked status once. Shared by the poll loop and the manual
  // Refresh button. Returns null until the vault tracker has written the record
  // (404 right after submit), so we keep polling and surface "checking".
  useEffect(() => {
    statusGeneration.current++;
    setStatusChecking(false);
    setStatusIssue(null);
  }, [txid]);

  const checkStatus = useCallback(
    async (rescan = false) => {
      if (!txid) return;
      const generation = ++statusGeneration.current;
      setStatusChecking(true);
      try {
        const rec = await fetchSwapStatus(txid, rescan);
        if (generation !== statusGeneration.current) return;
        if (rec && rec.txid === txid) {
          setStatus(rec);
          if (isTerminal(rec.status) && !isTerminal(statusRef.current?.status)) void refreshPortfolio();
          if (rec.statusCheck && !rec.statusCheck.error) {
            setStatusCheckedAt(rec.statusCheck.checkedAt);
            setStatusIssue(null);
          } else if (!isTerminal(rec.status)) {
            setStatusIssue({ hint: 'Live status is unavailable. Showing the last saved status.' });
          }
        } else {
          setStatusIssue({ hint: 'Waiting for Desktop to register this swap.' });
        }
      } catch (e) {
        if (generation === statusGeneration.current)
          setStatusIssue({ error: e instanceof Error ? e.message : 'Could not refresh swap status.' });
      } finally {
        if (generation === statusGeneration.current) setStatusChecking(false);
      }
    },
    [txid],
  );

  // Poll status on the submitted screen. The interval itself only depends on
  // screen+txid; terminal state is read from statusRef so it never restarts.
  useEffect(() => {
    if (screen !== 'submitted' || !txid) return;
    let cancelled = false;
    checkStatus();
    const t = setInterval(() => {
      if (cancelled || isTerminal(statusRef.current?.status)) return;
      checkStatus();
    }, 4000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [screen, txid, checkStatus]);

  // Accelerator: subscribe to Pioneer's SSE feed (via the background) for the
  // swap's addresses. A tx:incoming on the destination fires an instant status
  // refresh so "output arrived" shows in real time. The poll above is the
  // source of truth; this only nudges it (and lights the "Live" indicator).
  useEffect(() => {
    if (screen !== 'submitted' || !txid || !submittedFrom || !submittedTo) return;
    setSseLive(false);
    const listener = (msg: any) => {
      if (msg?.type !== 'SWAP_EVENT' || msg.txid !== txid) return;
      if (msg.event?.type === 'connected') setSseLive(true);
      if (msg.event?.type === 'tx:incoming' || msg.event?.type === 'tx:confirmed') checkStatus();
    };
    try {
      chrome.runtime.onMessage.addListener(listener);
      chrome.runtime.sendMessage({
        type: 'SWAP_WATCH',
        txid,
        fromCaip: submittedFrom.caip,
        toCaip: submittedTo.caip,
      });
    } catch {
      /* ignore — poll still drives the UI */
    }
    return () => {
      try {
        chrome.runtime.onMessage.removeListener(listener);
        chrome.runtime.sendMessage({ type: 'SWAP_UNWATCH' });
      } catch {
        /* ignore */
      }
      setSseLive(false);
    };
  }, [screen, txid, submittedFrom, submittedTo, checkStatus]);

  const newSwap = () => {
    statusGeneration.current++;
    setTxid('');
    setStatus(null);
    setStatusCheckedAt(null);
    setStatusIssue(null);
    setStatusChecking(false);
    setSseLive(false);
    setAmount('');
    setQuote(null);
    setExecError(null);
    refreshFunding();
    setScreen('input');
  };

  return (
    <div style={{ position: 'relative', minHeight: '100%', height: '100%', background: T.bg, color: T.text }}>
      <style>{SWAP_KEYFRAMES}</style>

      {screen === 'loading' && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            height: '100%',
            minHeight: 320,
          }}>
          <Spinner color="kk.accent" />
          <div style={{ fontSize: 13, color: T.faint }}>Loading swap…</div>
        </div>
      )}

      {screen === 'load-error' && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            height: '100%',
            minHeight: 320,
            padding: 20,
          }}>
          <RequestNotice error={loadError} context="load" />
          <PrimaryBtn T={T} ghost onClick={() => setScreen('history')}>
            View swap history
          </PrimaryBtn>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 8,
              width: '100%',
              maxWidth: 260,
              marginTop: 6,
            }}>
            <PrimaryBtn T={T} ghost onClick={onClose} icon={<Icon d={I.left} size={13} />}>
              Back
            </PrimaryBtn>
            <PrimaryBtn T={T} onClick={() => setReloadTick(t => t + 1)} icon={<Icon d={I.refresh} size={13} />}>
              Retry
            </PrimaryBtn>
          </div>
        </div>
      )}

      {screen === 'input' && from && to && (
        <SwapScreen
          T={T}
          from={from}
          to={to}
          amount={amount}
          fromBalance={fromBalance}
          ethFunding={source}
          fundingError={nativeEth && fundingError}
          onRefreshFunding={refreshFunding}
          pending={pending}
          quote={quote}
          quoteLoading={quoteLoading}
          quoteError={quoteError}
          execError={execError}
          onDismissError={() => {
            edit();
            setAmount('');
          }}
          onRefreshQuote={edit}
          onAmount={value => {
            edit();
            setAmount(value);
          }}
          onPickFrom={() => setPickerSide('from')}
          onPickTo={() => setPickerSide('to')}
          onFlip={flip}
          onBack={onClose}
          onReview={goToReview}
          onHistory={() => setScreen('history')}
        />
      )}

      {screen === 'input' && (!from || !to) && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            height: '100%',
            minHeight: 320,
            padding: 24,
            textAlign: 'center',
          }}>
          {balancesLoading ? (
            <>
              <SpinningDevice scale={0.34} durationSeconds={11} label="SYNCING" />
              <div style={{ fontSize: 13, color: T.faint }}>Checking your KeepKey balances…</div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 14, color: T.text }}>Nothing to swap</div>
              <div style={{ fontSize: 12, color: T.faint }}>
                Your KeepKey has no swappable balances yet. Receive funds, then come back to swap.
              </div>
              <div style={{ width: 160 }}>
                <PrimaryBtn T={T} ghost onClick={() => setScreen('history')}>
                  View swap history
                </PrimaryBtn>
                <PrimaryBtn T={T} onClick={onClose}>
                  Close
                </PrimaryBtn>
              </div>
            </>
          )}
        </div>
      )}

      {screen === 'history' && (
        <SwapHistory
          T={T}
          onBack={() => {
            if (txid) {
              setScreen('submitted');
              return;
            }
            if (nativeEth) {
              refreshFunding();
              setQuote(null);
            }
            setScreen(loadError ? 'load-error' : 'input');
          }}
        />
      )}

      {screen === 'review' && from && to && quote && (
        <SwapReview
          T={T}
          from={from}
          to={to}
          amount={amount}
          quote={quote}
          onBack={() => setScreen('input')}
          onConfirm={confirm}
        />
      )}

      {screen === 'checking' && (
        <div role="status" style={{ display: 'grid', justifyItems: 'center', gap: 12, padding: 32 }}>
          <Spinner color="kk.accent" />
          Checking ETH balance and network fee…
        </div>
      )}
      {screen === 'submitting' && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            height: '100%',
            minHeight: 320,
            padding: 24,
            textAlign: 'center',
          }}>
          <SpinningDevice scale={0.42} durationSeconds={9} label="CONFIRM" />
          <div style={{ fontSize: 14, color: T.text }}>Confirm on your KeepKey</div>
          <div style={{ fontSize: 12, color: T.faint }}>
            {from && to && quote && canRequestSolanaSwapReview(swapExecutionParams(from, to, amount, quote))
              ? 'Review the swap on your KeepKey. On supported routes, wait for the blockhash refresh, then hold the button to sign.'
              : 'Review the swap details on the device and press the button to sign.'}
          </div>
        </div>
      )}

      {screen === 'submitted' && submittedFrom && submittedTo && (
        <SwapProgress
          T={T}
          from={submittedFrom}
          to={submittedTo}
          fromAmount={submittedAmount}
          expectedOutput={quote?.expectedOutput || ''}
          provider={quote?.swapper || quote?.integration}
          txid={txid}
          status={status}
          estimatedTime={quote?.estimatedTime}
          submittedAt={submittedAt}
          statusError={statusIssue?.error}
          statusHint={statusIssue?.hint}
          checking={statusChecking}
          checkedAt={statusCheckedAt}
          live={sseLive}
          onRefresh={() => void checkStatus(true)}
          onNewSwap={newSwap}
          onHistory={() => setScreen('history')}
          onClose={onClose}
        />
      )}

      {pickerSide && (
        <AssetPicker
          T={T}
          assets={assets}
          excludeCaip={pickerSide === 'from' ? to?.caip : from?.caip}
          title={pickerSide === 'from' ? 'Swap from' : 'Swap to'}
          side={pickerSide}
          balanceByCaip={balanceByCaip}
          balancesLoading={balancesLoading}
          onSelect={pickAsset}
          onClose={() => setPickerSide(null)}
        />
      )}
    </div>
  );
}

export default Swap;
