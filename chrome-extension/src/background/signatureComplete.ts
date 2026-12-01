import { requestStorage } from '@extension/storage';

/**
 * A signature is done: tell the panel, and drop the event from storage so a
 * reopened panel (or a bex_approve with no panel) doesn't show "confirm on your
 * KeepKey" for a request that already finished (KEEPKEY-192).
 */
export function signatureComplete(eventId: string | undefined, extra: Record<string, unknown> = {}): void {
  chrome.runtime.sendMessage({ action: 'signature_complete', eventId, ...extra }).catch(() => {});
  if (eventId) requestStorage.removeEventById(eventId).catch(() => {});
}
