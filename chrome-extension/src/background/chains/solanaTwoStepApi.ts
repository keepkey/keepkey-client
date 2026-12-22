import { readSolanaVaultResponse, solanaConnectionError } from './solanaVaultResponse';
import { base64 } from '@scure/base';
import { SIGNING_TIMEOUT_MS } from '../../signingTimeouts';
import { getVaultApiKey, type ClearSignReport } from '../clearSignReport';
import { assertTwoStepTransfer, verifyTwoStepTransfer, type SolanaBlockhashLifetime } from './solanaTwoStep';

const NETWORK = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const VAULT = 'http://localhost:1646';

async function request(path: string, body?: object, timeout = 30_000) {
  const response = await fetch(VAULT + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await getVaultApiKey()}` },
    cache: 'no-store',
    redirect: 'error',
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeout),
  }).catch(error => {
    throw solanaConnectionError(error);
  });
  if (!body && response.status === 404) return { version: 1, available: false };
  const data = await readSolanaVaultResponse(response, path === '/solana/sign-transfer-two-step');
  if (data?.version !== 1) throw new Error('Unsupported Solana review response from Desktop.');
  return data;
}

/** Only a missing route on an older Desktop or a known negative capability
 * may select the original flow. Never downgrade after issuing a review. */
export async function getSolanaTwoStepSupport(): Promise<boolean> {
  const result = await request('/solana/two-step', undefined, 10_000);
  if (result.available === false) {
    if (result.reason === 'locked') throw new Error('Unlock KeepKey and review the Solana request again.');
    if (result.reason !== undefined && result.reason !== 'unsupported') {
      throw new Error('Solana review unavailable. Check the KeepKey connection and try again.');
    }
    // Older Desktop returns 404 or a bare negative response.
    if (
      (result.network !== undefined && result.network !== NETWORK) ||
      (result.capability !== undefined && result.capability !== 36)
    ) {
      throw new Error('Invalid Solana two-step capability response.');
    }
    return false;
  }
  if (result.available !== true || result.capability !== 36 || result.network !== NETWORK) {
    throw new Error('Invalid Solana two-step capability response.');
  }
  return true;
}

export interface SignedNativeTransfer {
  signature: string;
  serializedTx: string;
  lifetime: SolanaBlockhashLifetime;
  clearSignReport: ClearSignReport;
}

export async function prepareTwoStepTransfer(
  original: Uint8Array,
  owner: string,
  recipient: string,
  lamports: bigint,
  path: number[],
) {
  const { reviewId, clearSignReport } = await request('/solana/two-step/prepare', {
    raw_tx: base64.encode(original),
    owner,
    recipient,
    lamports: String(lamports),
    address_n: path,
  });
  if (typeof reviewId !== 'string' || !/^[a-f0-9-]{36}$/i.test(reviewId)) throw new Error('Missing SOL review ID.');
  assertTwoStepTransfer(original, owner, recipient, lamports, clearSignReport);
  // The one-use reference and the immutable copy stay in the background.
  const reviewed = structuredClone(clearSignReport);
  const bytes = Uint8Array.from(original);
  let attempted = false;
  return {
    clearSignReport,
    async sign(): Promise<SignedNativeTransfer> {
      if (attempted) throw new Error('SOL review was already used.');
      attempted = true;
      const result = await request('/solana/sign-transfer-two-step', { reviewId }, SIGNING_TIMEOUT_MS);
      if (typeof result.serializedTx !== 'string' || result.serializedTx.length !== 288)
        throw new Error('Invalid signed SOL transfer.');
      const verified = await verifyTwoStepTransfer(
        bytes,
        base64.decode(result.serializedTx),
        owner,
        recipient,
        lamports,
        reviewed,
        result,
      );
      return { ...verified, serializedTx: result.serializedTx, clearSignReport: result.clearSignReport };
    },
  };
}

export async function checkSolanaBroadcastLifetime(endpoint: string, lifetime: SolanaBlockhashLifetime) {
  const rpc = async (method: string, params: unknown[]) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(6_000),
      redirect: 'error',
    });
    const body = await response.json();
    if (!response.ok || body?.error) throw new Error('Could not verify the Solana blockhash before submission.');
    return body?.result;
  };
  const config = { commitment: 'confirmed', minContextSlot: lifetime.minContextSlot };
  const [genesis, height, valid] = await Promise.all([
    rpc('getGenesisHash', []),
    rpc('getBlockHeight', [config]),
    rpc('isBlockhashValid', [lifetime.blockhash, config]),
  ]);
  if (
    genesis !== GENESIS ||
    !Number.isSafeInteger(height) ||
    height <= 0 ||
    height >= lifetime.lastValidBlockHeight ||
    valid?.value !== true ||
    !Number.isSafeInteger(valid.context?.slot) ||
    valid.context.slot < lifetime.minContextSlot
  ) {
    throw new Error('Solana network changed or the refreshed blockhash expired. Transfer was not submitted.');
  }
}
