import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { base58, hex } from '@scure/base';
import type { ClearSignReport } from '../clearSignReport';
import { parseSolanaWire } from './solanaTxSummary';

const SIGNATURE_BYTES = 64;

/** Two matching reports can still describe different bytes than the request.
 * Vault 1.7.7 hashes the original wire when simulation is unavailable. */
export function assertSolanaReportBytes(original: Uint8Array, report?: ClearSignReport, offset?: number) {
  if (!report) return;
  const messageOffset = offset ?? parseSolanaWire(original).messageOffset;
  const matches = (bytes: Uint8Array) => report.transactionFingerprint === hex.encode(sha256(bytes));
  if (
    report.chain !== 'Solana' ||
    (!matches(original.subarray(messageOffset)) && !(report.simulation?.status === 'unavailable' && matches(original)))
  ) {
    throw new Error('ClearSign report does not match the requested Solana transaction');
  }
}

/**
 * The device may fill only the selected account's signature slot. The fee
 * payer can be a different signer. A sign-only caller may collect signatures
 * later, but a transaction the extension broadcasts must already be complete.
 */
export async function assertSolanaSignedWire(
  original: Uint8Array,
  signed: Uint8Array,
  owner: string,
  requireComplete: boolean,
  finalReport?: ClearSignReport,
): Promise<void> {
  const { messageOffset, signers } = parseSolanaWire(original);
  assertSolanaReportBytes(original, finalReport, messageOffset);
  const slot = signers.indexOf(owner);
  if (slot < 0) throw new Error('The selected Solana account is not a required signer');

  // Compare the original wire bytes, including the signature count, other
  // signatures, version prefix, blockhash and lookup tables. Never reserialize.
  const start = 1 + slot * SIGNATURE_BYTES;
  if (
    signed.length !== original.length ||
    original.some((byte, i) => (i < start || i >= start + SIGNATURE_BYTES) && byte !== signed[i])
  ) {
    throw new Error('Signed Solana transaction differs from the approved transaction outside the selected signature');
  }

  const message = original.subarray(messageOffset);
  for (const [i, signer] of signers.entries()) {
    if (i !== slot && !requireComplete) continue;
    const offset = 1 + i * SIGNATURE_BYTES;
    const signature = signed.subarray(offset, offset + SIGNATURE_BYTES);
    if (!signature.some(byte => byte !== 0)) throw new Error('Missing required Solana signature');
    if (!ed25519.verify(signature, message, base58.decode(signer), { zip215: false })) {
      throw new Error('Invalid Solana signature for the approved transaction');
    }
  }
}
