import { fetchSwapStatus } from './swapApi';
import type { SwapHistoryRecord } from './types';

// Desktop includes these identifiers on both history and status records.
// They stay local to the check and are never shown or sent back to Desktop.
type TrackedSwap = SwapHistoryRecord & { id?: string; walletId?: string; deviceId?: string };

export async function refreshHistoryRecord(saved: TrackedSwap): Promise<SwapHistoryRecord | null> {
  const next: TrackedSwap | null = await fetchSwapStatus(saved.txid, true);
  // Status requests can be shared with an in-flight check on the submitted
  // screen. Never attach an older reply or a different wallet's row.
  if (
    !next ||
    next.txid !== saved.txid ||
    typeof next.status !== 'string' ||
    !next.status ||
    next.id !== saved.id ||
    next.walletId !== saved.walletId ||
    next.deviceId !== saved.deviceId ||
    (next.fromAmount != null && next.fromAmount !== saved.fromAmount) ||
    (next.fromCaip != null && next.fromCaip !== saved.fromCaip) ||
    (next.toCaip != null && next.toCaip !== saved.toCaip) ||
    (next.updatedAt ?? 0) < (saved.updatedAt ?? 0) ||
    (next.statusCheck?.checkedAt ?? 0) < (saved.statusCheck?.checkedAt ?? 0)
  ) {
    return null;
  }
  return {
    ...saved,
    status: next.status,
    statusCheck: next.statusCheck,
    updatedAt: next.updatedAt,
    receivedOutput: next.receivedOutput,
    verifiedDepositAmount: next.verifiedDepositAmount ?? saved.verifiedDepositAmount,
    outboundTxid: next.outboundTxid,
    completedAt: next.completedAt,
  };
}
