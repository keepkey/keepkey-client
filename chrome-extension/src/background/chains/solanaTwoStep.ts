import { sha256 } from '@noble/hashes/sha256';
import { base58, base64, hex } from '@scure/base';
import type { ClearSignReport, EffectFinding } from '../clearSignReport';
import { assertSolanaSignedWire } from './solanaSignedWire';
import { parseSolanaWire } from './solanaTxSummary';

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
// Only the extension-built legacy transfer has this fixed layout: one slot,
// three header bytes, a single-byte key count, and three static public keys.
const MESSAGE = 1 + 64;
const BLOCKHASH = MESSAGE + 3 + 1 + 3 * 32;
const TRANSFER_SIZE = BLOCKHASH + 32 + 1 + 1 + 1 + 2 + 1 + 12;

export type SolanaBlockhashLifetime = { blockhash: string; lastValidBlockHeight: number; minContextSlot: number };
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const hashBytes = (tx: Uint8Array) => tx.subarray(BLOCKHASH, BLOCKHASH + 32);
const fingerprint = (tx: Uint8Array) => hex.encode(sha256(tx.subarray(MESSAGE)));

function checkTransfer(original: Uint8Array, owner: string, recipient: string, lamports: bigint) {
  const { messageOffset, v0, keys, rawIxs } = parseSolanaWire(original);
  const ix = rawIxs[0];
  if (
    original.length !== TRANSFER_SIZE ||
    messageOffset !== MESSAGE ||
    original.subarray(1, MESSAGE).some(Boolean) ||
    v0 ||
    original[MESSAGE + 2] !== 1 ||
    keys.length !== 3 ||
    keys[0] !== owner ||
    keys[1] !== recipient ||
    keys[2] !== SYSTEM_PROGRAM ||
    !hashBytes(original).some(Boolean) ||
    rawIxs.length !== 1 ||
    ix.pid !== 2 ||
    ix.accts.length !== 2 ||
    ix.accts[0] !== 0 ||
    ix.accts[1] !== 1 ||
    ix.data.length !== 12
  ) {
    throw new Error('Expected a single unsigned native SOL transfer to the approved recipient');
  }
  const data = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
  if (data.getUint32(0, true) !== 2 || lamports <= 0n || data.getBigUint64(4, true) !== lamports) {
    throw new Error('Solana System transfer or lamport amount differs from approval');
  }
}

function findings(lines: EffectFinding[]) {
  if (!Array.isArray(lines)) throw new Error('Missing Solana risk findings');
  return lines.map(line => {
    if (
      !line ||
      typeof line.code !== 'string' ||
      typeof line.message !== 'string' ||
      (line.severity !== 'info' && line.severity !== 'warning')
    )
      throw new Error('Unsafe Solana risk finding');
    return [line.code, line.severity, line.message];
  });
}

// Vault normalizes native effects relative to the fee payer. For this exact
// instruction the only observed change must be the send plus the SOL fee.
// Slots, generation times and fingerprint-bearing claims change on refresh.
function checkReport(report: ClearSignReport, tx: Uint8Array, owner: string, lamports: bigint) {
  const digest = fingerprint(tx);
  // The Vault REST schema includes these fields on the nested EffectReport.
  const sim = report?.simulation as ClearSignReport['simulation'] & {
    version: number;
    chain: string;
    transactionFingerprint: string;
  };
  if (
    report?.version !== 1 ||
    report.chain !== 'Solana' ||
    report.transactionFingerprint !== digest ||
    sim?.version !== 1 ||
    sim.chain !== 'Solana' ||
    sim.transactionFingerprint !== digest
  )
    throw new Error('Solana ClearSign fingerprint does not match the transfer');

  const slot = Number(sim.stateReference?.blockOrSlot);
  if (
    report.protectionLevel !== 'P3' ||
    report.descriptor?.source !== 'none' ||
    report.descriptor.authenticated !== false ||
    sim.status !== 'success' ||
    sim.completeness?.accountCoverage !== 'complete' ||
    sim.completeness.tokenCoverage !== 'complete' ||
    sim.completeness.authorityCoverage !== 'complete' ||
    !['complete', 'unknown'].includes(sim.completeness.innerExecution) ||
    !positive(slot) ||
    sim.stateReference.blockOrSlot !== String(slot) ||
    !Array.isArray(sim.authorityChanges) ||
    sim.authorityChanges.length ||
    !Array.isArray(sim.unknowns) ||
    sim.unknowns.length ||
    !Array.isArray(sim.invokedCode) ||
    sim.invokedCode.length !== 1 ||
    sim.invokedCode[0]?.address !== SYSTEM_PROGRAM ||
    sim.invokedCode[0].invocation !== 'program' ||
    (report.deviceVerification && !['not-attempted', 'verified'].includes(report.deviceVerification.status)) ||
    report.rating !== undefined
  )
    throw new Error('Unsafe or incomplete Solana transfer review');

  const fee = sim.fee;
  if (
    fee?.asset !== 'SOL' ||
    typeof fee.amount !== 'string' ||
    !positive(Number(fee.amount)) ||
    String(Number(fee.amount)) !== fee.amount
  )
    throw new Error('Missing or invalid Solana transfer fee');

  const change = sim.assetChanges?.[0];
  if (
    !Array.isArray(sim.assetChanges) ||
    sim.assetChanges.length !== 1 ||
    change?.confidence !== 'observed' ||
    change.account !== owner ||
    change.asset?.kind !== 'native' ||
    change.asset.id !== 'solana:native' ||
    change.asset.symbol !== 'SOL' ||
    change.asset.decimals !== 9 ||
    change.delta !== String(-lamports - BigInt(fee.amount))
  )
    throw new Error('Solana simulation does not match the approved transfer and fee');

  const risks = JSON.stringify([
    findings(sim.warnings),
    findings(report.findings),
    findings(report.limitations),
    sim.completeness.innerExecution,
    sim.stateReference.endpoint,
    sim.invokedCode[0].codeHash,
  ]);
  return { slot, digest, fee: fee.amount, risks };
}

/** This check is exclusively for a locally constructed native SOL transfer. */
export function assertTwoStepTransfer(
  original: Uint8Array,
  owner: string,
  recipient: string,
  lamports: bigint,
  initialReport: ClearSignReport,
): void {
  checkTransfer(original, owner, recipient, lamports);
  checkReport(initialReport, original, owner, lamports);
}

export async function verifyTwoStepTransfer(
  original: Uint8Array,
  signed: Uint8Array,
  owner: string,
  recipient: string,
  lamports: bigint,
  initialReport: ClearSignReport,
  result: any,
): Promise<{ signature: string; lifetime: SolanaBlockhashLifetime }> {
  checkTransfer(original, owner, recipient, lamports);
  const initial = checkReport(initialReport, original, owner, lamports);
  if (
    result?.originalFingerprint !== initial.digest ||
    (result.version !== undefined && result.version !== 1) ||
    signed.length !== TRANSFER_SIZE ||
    result.serializedTx !== base64.encode(signed)
  )
    throw new Error('Solana signing result is not bound to the reviewed transfer');

  const hash = hashBytes(signed);
  const blockhash = base58.encode(hash);
  const { minContextSlot, lastValidBlockHeight } = result.lifetime ?? {};
  if (
    !hash.some(Boolean) ||
    blockhash === base58.encode(hashBytes(original)) ||
    result.lifetime?.blockhash !== blockhash ||
    !positive(lastValidBlockHeight) ||
    !positive(minContextSlot) ||
    minContextSlot < initial.slot
  )
    throw new Error('Missing or invalid refreshed Solana blockhash lifetime');

  const final = checkReport(result.clearSignReport, signed, owner, lamports);
  if (final.slot < minContextSlot || final.fee !== initial.fee || final.risks !== initial.risks) {
    throw new Error('Solana simulation slot, fee or risks changed during review');
  }

  // Construct the only acceptable final message from the approved bytes.
  // Uint8Array.from copies Buffer inputs too. Never modify the approved wire.
  const expected = Uint8Array.from(original);
  expected.set(hash, BLOCKHASH);
  const signature = base58.encode(signed.subarray(1, MESSAGE));
  await assertSolanaSignedWire(expected, signed, owner, true);
  return { signature, lifetime: { blockhash, minContextSlot, lastValidBlockHeight } };
}
