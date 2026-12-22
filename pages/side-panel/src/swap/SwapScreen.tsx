// SwapScreen — the input view. Faithful port of the design's SwapScreen, but
// presentational: Swap.tsx owns from/to/amount/quote and fetches real quotes.
import React, { useState } from 'react';
import type { SwapTheme } from './theme';
import type { UiAsset, SwapQuote, SwapHistoryRecord } from './types';
import { ETH_CAIP, ethSwapAmounts, type EthFunding } from './swapFunding';
import { Icon, I } from './icons';
import { TokenButton, PrimaryBtn, IconBtn, fmtCrypto } from './ui';
import { fonts } from '../styles/tokens';
import { RequestNotice } from '../approval/RequestIssue';
import type { SwapExecutionError } from './swapApi';

export function SwapScreen({
  T,
  from,
  to,
  amount,
  fromBalance,
  ethFunding,
  fundingError,
  onRefreshFunding,
  pending,
  quote,
  quoteLoading,
  quoteError,
  execError,
  onDismissError,
  onRefreshQuote,
  onAmount,
  onPickFrom,
  onPickTo,
  onFlip,
  onBack,
  onReview,
  onHistory,
}: {
  T: SwapTheme;
  from: UiAsset;
  to: UiAsset;
  amount: string;
  fromBalance?: number;
  ethFunding?: EthFunding | null;
  fundingError?: boolean;
  onRefreshFunding?: () => void;
  pending?: SwapHistoryRecord | null;
  quote: SwapQuote | null;
  quoteLoading: boolean;
  quoteError: string | null;
  execError: SwapExecutionError | null;
  onDismissError: () => void;
  onRefreshQuote: () => void;
  onAmount: (v: string) => void;
  onPickFrom: () => void;
  onPickTo: () => void;
  onFlip: () => void;
  onBack: () => void;
  onReview: () => void;
  onHistory?: () => void;
}) {
  const [showRoute, setShowRoute] = useState(false);
  const provider = quote?.swapper || quote?.integration;
  const out = quote ? parseFloat(quote.expectedOutput) : 0;
  const rate = quote && parseFloat(amount) > 0 ? out / parseFloat(amount) : 0;
  const uncertain = execError?.kind === 'broadcast_unknown';
  const needsBalance = from.caip === ETH_CAIP && !ethFunding;
  const budget = ethFunding && ethSwapAmounts(ethFunding, amount);
  const balanceBlocked = needsBalance || budget?.invalid || budget?.tooHigh;
  const validAmount = Number.isFinite(parseFloat(amount)) && parseFloat(amount) > 0;
  const canReview = !execError && !balanceBlocked && !!quote && !quoteLoading && !quoteError && validAmount;

  return (
    <div
      style={{
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        padding: '14px 14px 16px',
        animation: 'kk-rise .3s',
      }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
        <IconBtn T={T} onClick={onBack}>
          <Icon d={I.left} />
        </IconBtn>
        <div style={{ flex: 1, fontSize: 16, fontWeight: 600 }}>Swap</div>
        {onHistory && (
          <IconBtn T={T} onClick={onHistory} title="Swap history">
            <Icon d={I.clock} />
          </IconBtn>
        )}
        {provider && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              background: T.accentDim,
              border: `1px solid ${T.accentEdge}`,
              color: T.accent,
              fontSize: 11,
              fontWeight: 600,
            }}>
            <Icon d={I.bolt} size={12} /> {provider}
          </div>
        )}
      </div>

      {execError && (
        <div style={{ marginBottom: 12 }}>
          <RequestNotice
            context="swap"
            error={execError}
            kind={execError.kind}
            onClose={uncertain ? undefined : onDismissError}
          />
        </div>
      )}
      {pending && onHistory && !uncertain && (
        <button
          type="button"
          onClick={onHistory}
          style={{
            marginBottom: 12,
            padding: '10px 12px',
            borderRadius: 10,
            textAlign: 'left',
            color: T.accent,
            background: T.accentDim,
            fontSize: 12,
            cursor: 'pointer',
          }}>
          {pending.fromAmount} {pending.fromSymbol} → {pending.toSymbol} in progress · Check status
        </button>
      )}

      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {/* You pay */}
        <div style={{ padding: '14px 16px', borderRadius: 14, background: T.surface, border: `1px solid ${T.line}` }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 11,
              color: T.faint,
              marginBottom: 10,
            }}>
            <span style={{ letterSpacing: '.14em', textTransform: 'uppercase' }}>You pay</span>
            {fromBalance !== undefined && (
              <span>
                {ethFunding ? `Account ${ethFunding.accountIndex} · ` : 'Balance: '}
                <span className="mono">{ethFunding?.balance ?? fmtCrypto(fromBalance)}</span> {from.symbol}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              value={amount}
              onChange={e => {
                const value = e.target.value;
                if (/^\d*\.?\d*$/.test(value)) onAmount(value);
              }}
              inputMode="decimal"
              placeholder="0.0"
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: T.text,
                fontSize: 28,
                fontWeight: 700,
                letterSpacing: -0.5,
                fontFamily: fonts.mono,
                minWidth: 0,
              }}
            />
            <TokenButton T={T} asset={from} onClick={onPickFrom} />
          </div>
          {fromBalance !== undefined && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                {['50%', 'Max'].map(p => {
                  const value = budget
                    ? p === 'Max'
                      ? budget.max
                      : budget.half
                    : (fromBalance * (p === 'Max' ? 1 : 0.5)).toFixed(6);
                  const disabled = value === '0';
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={disabled}
                      onClick={() => onAmount(value)}
                      style={{
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: T.chip,
                        color: T.dim,
                        cursor: disabled ? 'default' : 'pointer',
                        opacity: disabled ? 0.5 : 1,
                        fontSize: 12,
                      }}>
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Flip */}
        <button
          onClick={onFlip}
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(-50%,-50%)',
            width: 34,
            height: 34,
            borderRadius: 10,
            zIndex: 2,
            background: T.surfaceHi,
            border: `1px solid ${T.lineHi}`,
            color: T.accent,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: `0 0 0 4px ${T.bg}`,
          }}>
          <Icon d={I.swap} size={16} />
        </button>

        {/* You receive */}
        <div style={{ padding: '14px 16px', borderRadius: 14, background: T.surface, border: `1px solid ${T.line}` }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 11,
              color: T.faint,
              marginBottom: 10,
            }}>
            <span style={{ letterSpacing: '.14em', textTransform: 'uppercase' }}>You receive</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              className="mono"
              style={{ flex: 1, fontSize: 28, fontWeight: 700, letterSpacing: -0.5, color: out ? T.text : T.faint }}>
              {quoteLoading ? '…' : out ? (out < 1 ? out.toFixed(6) : out.toFixed(4)) : '0.0'}
            </div>
            <TokenButton T={T} asset={to} onClick={onPickTo} />
          </div>
        </div>
      </div>

      {/* Route / errors */}
      {!uncertain && from.caip === ETH_CAIP && (
        <div
          role="status"
          style={{
            marginTop: 10,
            fontSize: 12,
            color: fundingError || budget?.tooHigh || budget?.invalid || budget?.max === '0' ? T.warn : T.dim,
          }}>
          {fundingError
            ? 'Could not refresh the ETH balance. Check your connection and try again.'
            : !ethFunding
              ? 'Checking ETH balance…'
              : budget?.invalid
                ? 'Enter an ETH amount with up to 18 decimal places.'
                : budget?.tooHigh && execError?.kind !== 'insufficient_swap_balance'
                  ? `Not enough ETH for the swap and network fee. Leave an estimated ${ethFunding.swapReserve} ETH for gas.`
                  : budget?.max === '0'
                    ? `Account ${ethFunding.accountIndex} has no ETH left after the estimated gas reserve of ${ethFunding.swapReserve} ETH. To use another account, open Swap from that account.`
                    : `Max leaves an estimated ${ethFunding.swapReserve} ETH for gas.`}
        </div>
      )}
      {quoteError ? (
        <div style={{ marginTop: 10 }}>
          <RequestNotice error={quoteError} context="quote" />
        </div>
      ) : quote ? (
        <div
          onClick={() => setShowRoute(!showRoute)}
          role="button"
          tabIndex={0}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setShowRoute(!showRoute);
            }
          }}
          style={{
            marginTop: 10,
            padding: '12px 14px',
            borderRadius: 12,
            background: T.surface,
            border: `1px solid ${T.line}`,
            cursor: 'pointer',
          }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
            <span style={{ color: T.dim, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Icon d={I.refresh} size={13} style={{ color: T.accent }} />
              <span className="mono">
                1 {from.symbol} ≈ {rate ? (rate < 1 ? rate.toFixed(6) : rate.toFixed(5)) : '—'} {to.symbol}
              </span>
            </span>
            <Icon d={I.chev} size={14} style={{ color: T.faint, transform: `rotate(${showRoute ? -90 : 90}deg)` }} />
          </div>
          {showRoute && (
            <div
              style={{
                marginTop: 10,
                paddingTop: 10,
                borderTop: `1px solid ${T.line}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}>
              {[
                ['Route', provider || '—'],
                ['Est. time', `~${Math.max(1, Math.round((quote.estimatedTime || 0) / 60))} min`],
                ['Min. received', `${quote.minimumOutput} ${to.symbol}`],
                ['Slippage', `${((quote.slippageBps || 0) / 100).toFixed(2)}%`],
                ['Fee', `${((quote.fees?.totalBps || 0) / 100).toFixed(2)}%`],
              ].map(([k, v]) => (
                <div key={k} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: T.faint }}>{k}</span>
                  <span className="mono" style={{ color: T.text }}>
                    {v}
                  </span>
                </div>
              ))}
              {quote.warning && <div style={{ fontSize: 11, color: T.warn }}>{quote.warning}</div>}
            </div>
          )}
        </div>
      ) : null}

      <div style={{ flex: 1, minHeight: 14 }} />

      <div
        style={{
          padding: '10px 12px',
          borderRadius: 10,
          marginBottom: 10,
          background: `linear-gradient(90deg, ${T.accentDim}, transparent)`,
          border: `1px solid ${T.accentEdge}`,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          fontSize: 12,
        }}>
        <Icon d={I.shield} size={14} style={{ color: T.accent }} />
        <span>Cross-chain swap is signed on your KeepKey device.</span>
      </div>

      {uncertain && onHistory ? (
        <PrimaryBtn T={T} onClick={onHistory} icon={<Icon d={I.clock} size={14} />}>
          View swap history
        </PrimaryBtn>
      ) : fundingError && onRefreshFunding ? (
        <PrimaryBtn T={T} onClick={onRefreshFunding} icon={<Icon d={I.refresh} size={14} />}>
          Refresh ETH balance
        </PrimaryBtn>
      ) : !balanceBlocked && !quote && !quoteLoading && validAmount ? (
        <PrimaryBtn T={T} onClick={onRefreshQuote} icon={<Icon d={I.refresh} size={14} />}>
          Get a new quote
        </PrimaryBtn>
      ) : (
        <PrimaryBtn T={T} onClick={onReview} icon={<Icon d={I.swap} size={14} />} disabled={!canReview}>
          {quoteLoading ? 'Getting quote…' : 'Review Swap'}
        </PrimaryBtn>
      )}
    </div>
  );
}
