// SwapProgress — the "Swap Submitted!" view. Faithful port of the design, but
// the timeline/status are driven by the real txid + polled SwapHistoryRecord
// instead of the mock interval.
import React, { useEffect, useState } from 'react';
import { SuccessMoment } from '../components/SuccessMoment';
import type { SwapTheme } from './theme';
import type { UiAsset, SwapHistoryRecord, SwapTrackingStatus } from './types';
import { Icon, I } from './icons';
import { PrimaryBtn, TokenGlyph, SwapEmblem, SwapTimeline, networkLabelFor } from './ui';
import { swapTiming } from './swapTiming';
import { RequestNotice } from '../approval/RequestIssue';

const PROG: Record<SwapTrackingStatus, number> = {
  signing: 0.04,
  pending: 0.12,
  confirming: 0.3,
  output_detected: 0.5,
  output_confirming: 0.72,
  output_confirmed: 1,
  completed: 1,
  failed: 0.5,
  refunded: 0.5,
};

// Human-readable status line per tracking phase.
const STATUS_LABEL: Record<SwapTrackingStatus, string> = {
  signing: 'Signing on device…',
  pending: 'Waiting for deposit confirmation…',
  confirming: 'Confirming deposit…',
  output_detected: 'Output detected on destination…',
  output_confirming: 'Confirming output…',
  output_confirmed: 'Output confirmed',
  completed: 'Funds have arrived.',
  failed: 'The swap failed.',
  refunded: 'The swap was refunded.',
};

function agoLabel(checkedAt: number | null): string {
  if (!checkedAt) return 'not checked yet';
  const s = Math.max(0, Math.round((Date.now() - checkedAt) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)}m ago`;
}

// A provider's refund reason may contain diagnostics or links. Keep the
// confirmed outcome and summarize recognizable causes with local copy.
function outcomeDetail(status: SwapHistoryRecord) {
  const reason = typeof status.refundReason === 'string' ? status.refundReason : '';
  if (/slippage|price limit|minimum output/i.test(reason)) return 'The rate moved outside the swap limits.';
  if (/insufficient liquidity/i.test(reason)) return 'The provider had insufficient liquidity for this swap.';
  if (/quote expired|expired quote/i.test(reason)) return 'The quote expired before the swap completed.';
  return status.status === 'refunded'
    ? 'Check your source account for the refund.'
    : 'Check the deposit transaction in KeepKey Desktop.';
}

function CopyTransactionId({ txid, label, T }: { txid: string; label: string; T: SwapTheme }) {
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (feedback === 'idle') return;
    const timer = setTimeout(() => setFeedback('idle'), 1500);
    return () => clearTimeout(timer);
  }, [feedback, txid]);

  return (
    <button
      type="button"
      aria-label={feedback === 'copied' ? `${label} copied` : `Copy ${label}`}
      title={feedback === 'failed' ? 'Copy failed. Try again.' : `Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(txid);
          setFeedback('copied');
        } catch {
          setFeedback('failed');
        }
      }}
      className="mono"
      style={{
        background: 'transparent',
        border: 'none',
        color: T.accent,
        cursor: 'pointer',
        fontSize: 11,
        fontWeight: 600,
        flexShrink: 0,
      }}>
      {feedback === 'copied' ? 'Copied' : feedback === 'failed' ? 'Retry' : 'Copy'}
    </button>
  );
}

export function SwapProgress({
  T,
  from,
  to,
  fromAmount,
  expectedOutput,
  provider,
  txid,
  status,
  estimatedTime,
  submittedAt,
  statusError,
  statusHint,
  checking,
  checkedAt,
  live,
  onRefresh,
  onNewSwap,
  onHistory,
  onClose,
}: {
  T: SwapTheme;
  from: UiAsset;
  to: UiAsset;
  fromAmount: string;
  expectedOutput: string;
  provider?: string;
  txid: string;
  status: SwapHistoryRecord | null;
  estimatedTime?: number;
  submittedAt?: number;
  statusError?: string | null;
  statusHint?: string;
  checking?: boolean;
  checkedAt?: number | null;
  live?: boolean;
  onRefresh?: () => void;
  onNewSwap: () => void;
  onHistory?: () => void;
  onClose: () => void;
}) {
  const st = status?.status;
  const prog = st ? PROG[st] : 0.04;
  const done = st === 'completed' || st === 'output_confirmed';
  const failed = st === 'failed' || st === 'refunded';
  const [mountedAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    setNow(Date.now());
    if (done || failed) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [txid, done, failed]);

  const timing = swapTiming(status?.createdAt ?? submittedAt ?? mountedAt, now, estimatedTime, status?.completedAt);
  const outNum = parseFloat(expectedOutput) || 0;

  const headline = failed
    ? st === 'refunded'
      ? 'Swap Refunded'
      : 'Swap Failed'
    : done
      ? 'Swap Complete!'
      : 'Swap Submitted!';
  const sub =
    failed && status
      ? outcomeDetail(status)
      : done
        ? 'Funds have arrived.'
        : st
          ? STATUS_LABEL[st]
          : 'Submitted — waiting for the tracker to pick it up…';
  const subColor = failed ? T.bad : done ? T.good : T.warn;

  return (
    <div
      style={{
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        padding: '16px',
        animation: 'kk-rise .3s',
      }}>
      <div style={{ textAlign: 'center', position: 'relative' }}>
        {provider && (
          <div
            style={{
              position: 'absolute',
              right: 0,
              top: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 10,
              color: T.accent,
              fontWeight: 600,
            }}>
            <Icon d={I.bolt} size={11} /> {provider}
          </div>
        )}
        {done && (
          // Plays once on arrival (keyed by txid); the funds landed on `to`'s network.
          <div style={{ marginTop: 10, marginBottom: 6 }}>
            <SuccessMoment key={txid} networkId={to.caip?.split('/')[0]} size={72} />
          </div>
        )}
        <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 6 }}>
          {headline}
        </div>
        <div className="mono" style={{ fontSize: 12, color: subColor, marginTop: 6 }}>
          {sub}
        </div>
      </div>

      {/* Live status / manual refresh */}
      {!done && !failed && statusError && (
        <div style={{ marginTop: 12 }}>
          <RequestNotice context="status" error={statusError} />
        </div>
      )}
      {!done && !failed && onRefresh && (
        <div
          style={{
            marginTop: 12,
            padding: '8px 10px 8px 12px',
            borderRadius: 10,
            background: T.surface,
            border: `1px solid ${T.line}`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: statusError || statusHint ? T.warn : checking || live ? T.accent : T.good,
              flexShrink: 0,
              animation: checking || live ? 'kk-pulse 1.2s infinite' : undefined,
            }}
          />
          <span style={{ fontSize: 11, color: T.faint, flex: 1, minWidth: 0 }}>
            {checking
              ? 'Checking status…'
              : statusHint || `${live && !statusError ? 'Live · ' : ''}Last checked ${agoLabel(checkedAt ?? null)}`}
          </span>
          <button
            onClick={onRefresh}
            disabled={checking}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 10px',
              borderRadius: 8,
              border: `1px solid ${T.lineHi}`,
              background: 'transparent',
              color: checking ? T.faint : T.text,
              fontSize: 11,
              fontWeight: 600,
              cursor: checking ? 'default' : 'pointer',
            }}>
            <Icon
              d={I.refresh}
              size={12}
              style={{ animation: checking ? 'kk-spin 0.9s linear infinite' : undefined }}
            />
            Refresh
          </button>
        </div>
      )}

      <div
        style={{
          marginTop: 14,
          padding: '18px 14px 16px',
          borderRadius: 16,
          background: `radial-gradient(120% 100% at 50% 0%, ${T.accentDim}, transparent 60%), ${T.surface}`,
          border: `1px solid ${T.line}`,
        }}>
        <SwapEmblem T={T} from={from} to={to} />
        <div style={{ marginTop: 16 }}>
          <SwapTimeline T={T} prog={prog} />
        </div>
      </div>

      {!done && !failed && (
        <div
          style={{
            marginTop: 10,
            padding: '12px 16px',
            borderRadius: 12,
            background: T.surface,
            border: `1px solid ${T.line}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}>
          <Icon d={I.refresh} size={14} style={{ color: T.good }} />
          <span className="mono" style={{ fontSize: 16, fontWeight: 700, color: T.good }}>
            {timing.elapsed}
          </span>
          <span className="mono" style={{ fontSize: 11, color: T.faint }}>
            Elapsed{timing.estimate ? ` · Est. ${timing.estimate}` : ''}
          </span>
          {timing.overdue && <span style={{ fontSize: 11, color: T.warn }}>Taking longer than estimated</span>}
        </div>
      )}

      {/* Pair card */}
      <div
        style={{
          marginTop: 10,
          padding: 16,
          borderRadius: 14,
          background: T.surface,
          border: `1px solid ${T.line}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <TokenGlyph asset={from} size={36} />
          <div style={{ minWidth: 0 }}>
            <div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
              {fromAmount} {from.symbol}
            </div>
            <div style={{ fontSize: 10, color: T.faint }}>{networkLabelFor(from)}</div>
          </div>
        </div>
        <Icon d={I.chev} size={16} style={{ color: T.accent, flexShrink: 0 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, justifyContent: 'flex-end' }}>
          <div style={{ textAlign: 'right', minWidth: 0 }}>
            <div className="mono" style={{ fontSize: 13, fontWeight: 600, color: T.good }}>
              {status?.receivedOutput
                ? `${parseFloat(status.receivedOutput) < 1 ? parseFloat(status.receivedOutput).toFixed(8) : parseFloat(status.receivedOutput).toFixed(4)}`
                : `~${outNum < 1 ? outNum.toFixed(8) : outNum.toFixed(4)}`}{' '}
              {to.symbol}
            </div>
            <div style={{ fontSize: 10, color: T.faint }}>{networkLabelFor(to)}</div>
          </div>
          <TokenGlyph asset={to} size={36} />
        </div>
      </div>

      {/* Tx hash */}
      <div
        style={{
          marginTop: 10,
          padding: '12px 14px',
          borderRadius: 12,
          background: T.surface,
          border: `1px solid ${T.line}`,
        }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="mono" style={{ fontSize: 11, color: T.faint }}>
            Tx
          </span>
          <span
            className="mono"
            title={txid}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 11,
              color: T.dim,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
            {txid}
          </span>
          <CopyTransactionId key={txid} txid={txid} label="input transaction ID" T={T} />
        </div>
        {status?.outboundTxid && (
          <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="mono" style={{ fontSize: 11, color: T.faint }}>
              Out
            </span>
            <span
              className="mono"
              title={status.outboundTxid}
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 11,
                color: T.dim,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
              {status.outboundTxid}
            </span>
            <CopyTransactionId
              key={status.outboundTxid}
              txid={status.outboundTxid}
              label="output transaction ID"
              T={T}
            />
          </div>
        )}
      </div>

      <div style={{ flex: 1, minHeight: 10 }} />

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {!done && !failed && onHistory ? (
          <PrimaryBtn T={T} ghost onClick={onHistory}>
            Swap history
          </PrimaryBtn>
        ) : (
          <PrimaryBtn T={T} ghost onClick={onNewSwap}>
            New Swap
          </PrimaryBtn>
        )}
        <PrimaryBtn T={T} onClick={onClose}>
          Close
        </PrimaryBtn>
      </div>
    </div>
  );
}
