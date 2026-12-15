import { createProviderRpcError, createTimeoutError, type ProviderRpcError } from '../utils';
import { VAULT_LOCKED_MESSAGE } from '../vaultDeviceAccess';

const rejected = new Set(['Signing rejected by user', 'User cancelled signing on device', 'Signing cancelled by user']);
const rejectionCodes = new Set([
  4001,
  'SOLANA_USER_REJECTED',
  'SOLANA_DEVICE_REJECTED',
  'USER_REJECTED',
  'USER_CANCELLED',
  'USER_CANCELED',
]);
const timeoutCodes = new Set(['TIMEOUT', 'APPROVAL_TIMEOUT', 'SIGNING_TIMEOUT']);

// The content bridge forwards only response.error. A bare string loses 4001
// in the injected provider. The extension's Send form still expects text.
export function solanaRejectionResponse(error: unknown, fromSidePanel: boolean) {
  const rejection = error as ProviderRpcError;
  if (rejection?.kind !== 'user_rejected' || rejection.code !== 4001) return;
  const { code, message } = rejection;
  return { error: fromSidePanel ? message : { code, message } };
}

export function solanaConnectionError(error: unknown) {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError'
    ? createTimeoutError('KeepKey Desktop timed out during the Solana request.')
    : createProviderRpcError(-32603, 'Could not receive a reply from KeepKey Desktop.');
}

/** Desktop also uses 403 for host checks, missing consent and policy refusals.
 * Only a signing route can report a user decision. Never render the raw body. */
export async function readSolanaVaultResponse(response: Response, signing: boolean) {
  const { status } = response;
  if (status === 423) throw Object.assign(new Error(VAULT_LOCKED_MESSAGE), { status });
  if (status === 401) throw createProviderRpcError(4100, 'Reconnect the extension to KeepKey Desktop.');
  if (status === 408 || status === 504)
    throw createTimeoutError('KeepKey Desktop timed out during the Solana request.');

  let body;
  try {
    body = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw solanaConnectionError(error);
    if (response.ok) throw createProviderRpcError(-32603, 'KeepKey Desktop returned an invalid Solana response.');
  }
  if (response.ok) return body;

  const reason = body?.code ?? body?.details?.code ?? body?.reason ?? body?.error?.code;
  if (reason === 'SOLANA_ORDER_EXPIRED')
    throw createProviderRpcError(4000, 'JupiterZ order expired. Request and review a new quote.');
  if (reason === 'SOLANA_ORDER_REVERTED')
    throw createProviderRpcError(4000, 'JupiterZ simulation failed. Request and review a new quote.');
  if (reason === 'SOLANA_SIGNER_CHANGED')
    throw createProviderRpcError(4100, 'The Solana signer changed. Review again.');
  if (reason === 'SOLANA_INVALID_SIGNATURE')
    throw createProviderRpcError(-32603, 'KeepKey returned an invalid Solana signature.');
  if (reason === 'SOLANA_REQUEST_CANCELLED') throw createProviderRpcError(-32603, 'Solana request cancelled.');
  if (timeoutCodes.has(reason)) throw createTimeoutError('KeepKey Desktop timed out during the Solana request.');
  if (status === 403) {
    if (signing && (reason == null ? rejected.has(body?.error) : rejectionCodes.has(reason))) {
      throw createProviderRpcError(4001, 'Signing request declined.', undefined, 'user_rejected');
    }
    throw createProviderRpcError(4100, 'KeepKey Desktop did not permit this Solana request.');
  }
  if (reason === 'UNSUPPORTED_FIRMWARE' || reason === 'UNSUPPORTED_DEVICE' || status === 501) {
    throw createProviderRpcError(4200, 'This KeepKey does not support the requested Solana operation.');
  }
  throw createProviderRpcError(-32603, `KeepKey Desktop could not complete the Solana request (HTTP ${status}).`);
}
