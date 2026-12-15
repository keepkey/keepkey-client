import { base58, hex } from '@scure/base';
import type { JupiterZOrder } from './solana-jupiterz';
import type { ParsedSolanaWire } from './solanaTxSummary';

const JUPITER_V6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

// V2 has a fixed terms header BEFORE the variable-length plan. Only preview
// when Vault walked the whole plan and its fields agree with the wire.
// See Vault 1.7.7 src/bun/solana-jupiter.ts. No token-ledger or RFQ layouts.
const routes = new Map([
  ['bb64facc31c4af14', 'routeV2'],
  ['9d8ab85215f4f324', 'exactOutRouteV2'],
  ['d19853937cfed8e9', 'sharedAccountsRouteV2'],
  ['3560e5cad8bbfa18', 'sharedAccountsExactOutRouteV2'],
]);

interface DecodedInstruction {
  programId: string;
  status: string;
  instructionName?: string;
  note?: string;
  args: Array<{ name: string; value: string }>;
  accounts: Array<{ label?: string; pubkey: string }>;
}

export interface VaultSolanaDecode {
  solanaDecodeError?: string;
  requiresBlindSigningConsent?: boolean;
  firmwareCannotSign?: boolean;
  solanaDecoded?: {
    jupiterZ?: JupiterZOrder;
    feePayer?: string;
    version: string;
    staticAccountCount: number;
    instructions: DecodedInstruction[];
    altResolutionIncomplete?: boolean;
    maxNetworkFeeLamports?: string;
  };
}

function isAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  try {
    return base58.decode(value).length === 32;
  } catch {
    return false;
  }
}

/** Advisory terms of ONE instruction. Never use them to authorize signing,
 * suppress unknown-program warnings or claim a minimum net wallet credit. */
export function jupiterPreview(wire: ParsedSolanaWire, owner: string, vault: VaultSolanaDecode) {
  const decoded = vault.solanaDecoded;
  if (!decoded || vault.solanaDecodeError || vault.firmwareCannotSign || decoded.altResolutionIncomplete) return;
  const { rawIxs, keys } = wire;
  if (
    decoded.version !== (wire.v0 ? 'v0' : 'legacy') ||
    decoded.staticAccountCount !== keys.length ||
    !Array.isArray(decoded.instructions) ||
    decoded.instructions.length !== rawIxs.length ||
    decoded.instructions.some((ix, i) => ix?.programId !== keys[rawIxs[i].pid])
  )
    return;
  const index = rawIxs.findIndex(ix => keys[ix.pid] === JUPITER_V6);
  if (index < 0 || rawIxs.some((ix, i) => i !== index && keys[ix.pid] === JUPITER_V6)) return;
  const { accts, data } = rawIxs[index];
  const ix = decoded.instructions[index];
  const name = routes.get(hex.encode(data.subarray(0, 8)));
  if (!name || ix.instructionName !== name || ix.status !== 'known' || ix.note) return;
  const shared = name.startsWith('shared');
  const exactOut = name.toLowerCase().includes('exactout');
  const offset = shared ? 9 : 8; // shared-account id follows the discriminator
  if (data.length < offset + 27 || !Array.isArray(ix.args) || !Array.isArray(ix.accounts)) return;
  if (accts.length < (shared ? 10 : 8) || ix.accounts.length !== accts.length) return;
  const view = new DataView(data.buffer, data.byteOffset + offset, data.length - offset);
  const first = view.getBigUint64(0, true);
  const quote = view.getBigUint64(8, true);
  const slippageBps = view.getUint16(16, true);
  const platformFeeBps = view.getUint16(18, true);
  const positiveSlippageBps = view.getUint16(20, true);
  const steps = view.getUint32(22, true);
  if (!first || !quote || !steps || steps > view.byteLength - 26) return;
  const terms = [
    [exactOut ? 'outAmount' : 'inAmount', first],
    [exactOut ? 'quotedInAmount' : 'quotedOutAmount', quote],
    ['slippageBps', slippageBps],
    ['platformFeeBps', platformFeeBps],
    ['positiveSlippageBps', positiveSlippageBps],
  ] as const;
  for (const [field, value] of terms) {
    const matches = ix.args.filter(arg => arg?.name === field);
    if (matches.length !== 1 || matches[0].value !== String(value)) return;
  }

  // Only Vault can resolve lookup accounts. Preserve that provenance. Never
  // identify a mint by symbol or use an account supplied in dApp metadata.
  const account = (i: number, label: string) => {
    const a = ix.accounts[i];
    if (i >= accts.length || a?.label !== label || !isAddress(a.pubkey)) return;
    if (accts[i] < keys.length && keys[accts[i]] !== a.pubkey) return;
    return a.pubkey;
  };
  const authorityIndex = shared ? 1 : 0;
  if (keys[accts[authorityIndex]] !== owner || account(authorityIndex, 'userTransferAuthority') !== owner) return;
  const mintIndex = shared ? 6 : 3;
  const inputMint = account(mintIndex, 'sourceMint');
  const outputMint = account(mintIndex + 1, 'destinationMint');
  if (!inputMint || !outputMint || inputMint === outputMint) return;
  const destination = shared ? account(5, 'destinationTokenAccount') : account(2, 'userDestinationTokenAccount');
  if (!destination || destination === JUPITER_V6) return;
  // A non-shared route can specify a second destination. Leave ambiguous
  // payouts to the expanded review. Jupiter uses its own id for an empty slot.
  if (!shared) {
    const optional = account(7, 'destinationTokenAccount');
    if (optional !== JUPITER_V6 && optional !== destination) return;
  }
  return {
    instruction: index + 1,
    exactOut,
    input: (exactOut ? quote : first).toString(),
    output: (exactOut ? first : quote).toString(),
    inputMint,
    outputMint,
    destination,
    lookupMints: accts[mintIndex] >= keys.length || accts[mintIndex + 1] >= keys.length,
    slippageBps,
    platformFeeBps,
    positiveSlippageBps,
  };
}
