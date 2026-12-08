/**
 * Native-asset sends for the UTXO, cosmos-family and XRP handlers are built by
 * KeepKey Desktop (POST /api/v2/tx/build), never by a server. Desktop picks the
 * sender keys, UTXOs, change and fee itself and answers with the exact body for
 * one of its existing sign routes, so the handler signs what was built unchanged.
 */
import { readFromVault, VAULT_LOCKED_MESSAGE } from '../vaultDeviceAccess';
import { createProviderRpcError, createTimeoutError, VAULT_REQUIRED_MESSAGE } from '../utils';
import type { ProviderRpcError } from '../utils';
import { assertAffordableDesktopBuild } from '../accountTxSafety';

export const TX_BUILD_PATH = '/api/v2/tx/build';

/** Script types Desktop's UTXO builder spends (per chain, Desktop decides and
 * answers 400 SCRIPT_TYPE_UNSUPPORTED for any other). */
export type TxBuildScriptType = 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr';

export interface TxBuildRequest {
  caip: string;
  to: string;
  amount?: string;
  isMax?: boolean;
  memo?: string;
  accountIndex?: number;
  /** UTXO only: the selected row. Desktop spends exactly (accountIndex,
   * scriptType), deriving every key itself on the device. */
  scriptType?: TxBuildScriptType;
}

export type TxBuildSignRoute =
  | '/utxo/sign-transaction'
  | '/cosmos/sign-amino'
  | '/osmosis/sign-amino'
  | '/thorchain/sign-amino-transfer'
  | '/mayachain/sign-amino-transfer'
  | '/xrp/sign-transaction'
  | '/solana/sign-transaction';

export interface TxBuildSummary {
  to: string;
  amount: string;
  fee: string;
  symbol: string;
  memo?: string;
  destinationTag?: string;
  /** UTXO: the account Desktop built from. Absent on a Desktop that predates
   * the scriptType field. */
  scriptType?: string;
  accountIndex?: number;
}

export interface TxBuildResponse {
  signRoute: TxBuildSignRoute;
  signBody: any;
  summary: TxBuildSummary;
}

/** The Transfer form's params[0] → the contract fields. Nothing else
 * (pubkeys, fee level, xpubs) is ever sent: Desktop derives the sender. A UTXO
 * row also names its script type and account, so Desktop spends that row. */
export function toBuildRequest(caip: string, params: any): TxBuildRequest {
  const isMax = params?.isMax === true;
  const request: TxBuildRequest = { caip, to: params?.recipient, isMax };
  if (!isMax) request.amount = String(params?.amount?.amount ?? '');
  if (typeof params?.memo === 'string' && params.memo.trim()) request.memo = params.memo;
  if (typeof params?.accountIndex === 'number') request.accountIndex = params.accountIndex;
  if (caip.startsWith('bip122:') && typeof params?.scriptType === 'string') {
    request.scriptType = params.scriptType as TxBuildScriptType;
    request.accountIndex = request.accountIndex ?? 0;
  }
  return request;
}

const SCRIPT_LABELS: Record<string, string> = {
  p2pkh: 'Legacy',
  'p2sh-p2wpkh': 'SegWit',
  p2wpkh: 'Native SegWit',
  p2tr: 'Taproot',
};

// BIP44/49/84/86 purpose Desktop derives each script type's account under.
const PURPOSE: Record<TxBuildScriptType, number> = { p2pkh: 44, 'p2sh-p2wpkh': 49, p2wpkh: 84, p2tr: 86 };
const HARDENED = 0x80000000;

/** A leg (input, or output paying back to the wallet) is the row when its
 * script type is the row's and its addressNList is [purpose', coin', account', ...]
 * for the row's purpose and account. The device signs what addressNList says. */
function legIsRow(leg: any, scriptType: TxBuildScriptType, accountIndex: number): boolean {
  const path = leg?.addressNList;
  return (
    leg?.scriptType === scriptType &&
    Array.isArray(path) &&
    path.length >= 3 &&
    path[0] === HARDENED + PURPOSE[scriptType] &&
    path[2] === HARDENED + accountIndex
  );
}

/** Refuse a build that is not the requested UTXO row, before the approval
 * exists, so the extension never signs coins from an account other than the
 * one on screen. No row (dApp transfer) skips the check. Every input and every
 * output back to the wallet (change) must be at the row's purpose and account. */
export function rowBuildMismatch(
  request: TxBuildRequest,
  build: TxBuildResponse,
  chainName: string,
): string | undefined {
  const { scriptType, accountIndex = 0 } = request;
  if (!scriptType) return undefined;
  const inputs: any[] = build.signBody?.inputs ?? [];
  const owned = ((build.signBody?.outputs ?? []) as any[]).filter(
    output => output?.addressNList !== undefined || output?.addressType === 'change' || output?.isChange,
  );
  const inputsMatch = inputs.length > 0 && [...inputs, ...owned].every(leg => legIsRow(leg, scriptType, accountIndex));
  // A Desktop without the field strips it and spends its own default account,
  // which is only provably the row for account 0 with matching inputs.
  if (build.summary.scriptType === undefined) {
    return accountIndex === 0 && inputsMatch
      ? undefined
      : `Update KeepKey Desktop to send from this ${chainName} account`;
  }
  if (build.summary.scriptType === scriptType && build.summary.accountIndex === accountIndex && inputsMatch) {
    return undefined;
  }
  return (
    `KeepKey Desktop built this send from a different account than the ` +
    `${SCRIPT_LABELS[scriptType] || scriptType} ${chainName} account ${accountIndex} selected in the extension. ` +
    'Nothing was signed.'
  );
}

/** User-facing text for a failed build. `status` is undefined when Desktop
 * could not be reached at all. `accountIndex` is the requested account. */
export function buildErrorMessage(
  status: number | undefined,
  bodyText: string,
  chainName: string,
  accountIndex = 0,
): string {
  if (!status) return VAULT_REQUIRED_MESSAGE;
  if (status === 404) return `Update KeepKey Desktop to send ${chainName} from the extension`;
  if (status === 423) return VAULT_LOCKED_MESSAGE;
  if (status === 401 || status === 403) {
    return 'KeepKey Desktop rejected the extension pairing. Re-pair the extension with KeepKey Desktop, then try again.';
  }
  try {
    const body = JSON.parse(bodyText);
    // Desktop loads Bitcoin account 0 at startup and adds the rest only when
    // the user asks, so the fix for a missing account is in Desktop.
    if (body?.code === 'ACCOUNT_NOT_FOUND') {
      return `Add ${chainName} account ${accountIndex} in KeepKey Desktop, then try again`;
    }
    const error = body?.error;
    if (typeof error === 'string' && error) return error;
  } catch {
    // not JSON: fall through to the raw text
  }
  return bodyText.trim() || `KeepKey Desktop could not build the ${chainName} transaction (${status})`;
}

/** Map whatever readFromVault threw to the provider error the dApp sees. */
export function toBuildError(error: any, chainName: string, accountIndex = 0): ProviderRpcError {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return createTimeoutError(`KeepKey Desktop did not finish building the ${chainName} transaction in time`);
  }
  if (typeof error?.status === 'number') {
    return createProviderRpcError(4000, buildErrorMessage(error.status, error.message ?? '', chainName, accountIndex));
  }
  // fetch() itself rejects with a TypeError when nothing listens on :1646.
  if (error instanceof TypeError) return createProviderRpcError(4000, buildErrorMessage(undefined, '', chainName));
  return createProviderRpcError(4000, error?.message || String(error));
}

export async function buildViaDesktop(
  sdk: any,
  caip: string,
  params: any,
  chainName: string,
): Promise<TxBuildResponse> {
  const request = toBuildRequest(caip, params);
  let build: TxBuildResponse;
  try {
    // Foreground: Desktop may derive the sender on the device (no button press).
    build = await readFromVault<TxBuildResponse>(sdk, TX_BUILD_PATH, request, true);
  } catch (error) {
    throw toBuildError(error, chainName, request.accountIndex);
  }
  if (!build?.signRoute || !build.signBody || !build.summary) {
    throw createProviderRpcError(4000, `KeepKey Desktop returned an incomplete ${chainName} transaction`);
  }
  const mismatch = rowBuildMismatch(request, build, chainName);
  if (mismatch) throw createProviderRpcError(4000, mismatch);
  const denom = caip.split('/denom:')[1];
  await assertAffordableDesktopBuild(caip.split('/')[0], build, denom);
  return build;
}
