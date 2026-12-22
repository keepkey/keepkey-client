// SwapHistory — past swaps from the vault tracker DB (GET /api/v1/swaps).
// An unavailable tracker must not look like an empty history after submission.
import React, { useEffect, useState } from 'react';
import { Spinner } from '@chakra-ui/react';
import type { SwapTheme } from './theme';
import type { SwapHistoryRecord } from './types';
import { fetchSwapHistory } from './swapApi';
import { refreshHistoryRecord } from './historyStatus';
import { Icon, I } from './icons';
import { IconBtn } from './ui';
import { RequestNotice } from '../approval/RequestIssue';

const STATUS_COLOR = (T: SwapTheme, s: string) =>
  s === 'completed' || s === 'output_confirmed' ? T.good : s === 'failed' || s === 'refunded' ? T.bad : T.warn;

const STATUS_TEXT: Record<string, string> = {
  signing: 'Signing',
  pending: 'Pending',
  confirming: 'Confirming',
  output_detected: 'Output detected',
  output_confirming: 'Confirming output',
  output_confirmed: 'Output confirmed',
  completed: 'Completed',
  failed: 'Failed',
  refunded: 'Refunded',
};

// Keep checks scoped to the mounted row. Reloading the list or changing
// wallets unmounts it, so a late reply cannot update the next history view.
export function SwapHistoryRow({ T, initial }: { T: SwapTheme; initial: SwapHistoryRecord }) {
  const [row, setRow] = useState(initial);
  const [checking, setChecking] = useState(false);
  const [unavailable, setUnavailable] = useState(!!initial.statusCheck?.error);
  const completed = row.status === 'completed';
  const failed = row.status === 'failed' || row.status === 'refunded';
  const received = completed && row.receivedOutput;
  const shortDeposit = (row.status === 'pending' || row.status === 'confirming') && row.verifiedDepositAmount;
  const checkedAt = row.statusCheck?.checkedAt;

  async function check() {
    setChecking(true);
    try {
      const next = await refreshHistoryRecord(row);
      if (next) setRow(next);
      setUnavailable(!next?.statusCheck?.checkedAt || !!next.statusCheck.error);
    } catch {
      setUnavailable(true);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div
      style={{
        padding: '12px 14px',
        borderRadius: 12,
        background: T.surface,
        border: `1px solid ${T.line}`,
        fontSize: 12,
        color: T.dim,
        overflowWrap: 'anywhere',
      }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className="mono" style={{ fontSize: 13, fontWeight: 600, color: T.text }}>
          Order · {row.fromAmount} {row.fromSymbol || '?'} → {row.toSymbol || '?'}
        </span>
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: '2px 8px',
            borderRadius: 999,
            color: STATUS_COLOR(T, row.status),
            background: T.chip,
            flexShrink: 0,
          }}>
          {STATUS_TEXT[row.status] || 'Status unavailable'}
        </span>
      </div>
      {shortDeposit && (
        <div role="status" style={{ marginTop: 8, color: T.warn, lineHeight: 1.5 }}>
          <strong>Deposit below the order amount</strong>
          <div>
            Ethereum confirmed {shortDeposit} ETH for this deposit. Settlement is still unconfirmed. Do not repeat the
            swap or send more funds.
          </div>
        </div>
      )}
      {!failed && (received || row.quotedOutput) && (
        <div style={{ marginTop: 6 }}>
          {received ? 'Received' : 'Quoted'}{' '}
          <span className="mono">
            {received || row.quotedOutput} {row.toSymbol}
          </span>
        </div>
      )}
      <div style={{ marginTop: 4, fontSize: 11 }}>
        {[row.createdAt && new Date(row.createdAt).toLocaleString(), row.swapper || row.integration]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer' }}>Deposit transaction ID</summary>
        <div className="mono" style={{ userSelect: 'all', marginTop: 4 }}>
          {row.txid}
        </div>
      </details>
      {row.outboundTxid && (completed || row.status === 'refunded') && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: 'pointer' }}>{completed ? 'Payout' : 'Refund'} transaction ID</summary>
          <div className="mono" style={{ userSelect: 'all', marginTop: 4 }}>
            {row.outboundTxid}
          </div>
        </details>
      )}
      {!completed && !failed && (
        <button
          type="button"
          disabled={checking}
          onClick={check}
          style={{
            marginTop: 10,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '7px 10px',
            borderRadius: 8,
            background: T.accentDim,
            color: T.accent,
            fontWeight: 600,
            cursor: checking ? 'wait' : 'pointer',
          }}>
          <Icon d={I.refresh} size={14} />
          {checking ? 'Checking…' : 'Check status'}
        </button>
      )}
      <div role="status" style={{ color: unavailable ? T.warn : T.dim, fontSize: 11 }}>
        {!checking && unavailable ? (
          <div style={{ marginTop: 6 }}>Live status unavailable. Showing the last saved status.</div>
        ) : !checking && checkedAt ? (
          <div style={{ marginTop: 6 }}>Checked at {new Date(checkedAt).toLocaleTimeString()}</div>
        ) : null}
      </div>
    </div>
  );
}

export function SwapHistory({ T, onBack }: { T: SwapTheme; onBack: () => void }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [rows, setRows] = useState<SwapHistoryRecord[]>([]);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await fetchSwapHistory({ limit: 50 });
        if (!cancelled) setRows(list);
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  return (
    <div
      style={{
        minHeight: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        padding: '14px 14px 16px',
      }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <IconBtn T={T} title="Back to swap" onClick={onBack}>
          <Icon d={I.left} />
        </IconBtn>
        <div style={{ flex: 1, fontSize: 16, fontWeight: 600 }}>Swap History</div>
        {!loading && (
          <IconBtn
            T={T}
            title="Reload swap history"
            onClick={() => {
              setLoading(true);
              setLoadError(false);
              setReload(n => n + 1);
            }}>
            <Icon d={I.refresh} />
          </IconBtn>
        )}
      </div>

      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 60 }}>
          <Spinner color="kk.accent" />
          <div style={{ fontSize: 12, color: T.faint }}>Loading history…</div>
        </div>
      ) : loadError ? (
        <RequestNotice error="Could not load swap history." context="status" />
      ) : rows.length === 0 ? (
        <div style={{ textAlign: 'center', color: T.faint, fontSize: 13, paddingTop: 60 }}>
          No swaps shown yet. Recent submissions can take a moment to appear. Reload history before trying again.
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map(row => (
            <SwapHistoryRow key={row.txid} initial={row} T={T} />
          ))}
        </div>
      )}
    </div>
  );
}
