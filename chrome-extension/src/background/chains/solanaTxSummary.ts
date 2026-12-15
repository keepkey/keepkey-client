/**
 * solanaTxSummary — what a Solana transaction actually does, for the approval
 * card. Decoded in the background (like hiveOpSummary), rendered by the side
 * panel; the card used to show "TO: N/A, AMOUNT: N/A" for every dApp tx.
 *
 * Pure leaf module (no imports) so vitest can load it. Parses the wire format
 * (legacy and v0), decodes the programs KeepKey can read — System, SPL Token /
 * Token-2022, Associated Token Account, Compute Budget, Memo — and flags every
 * other program as having effects this extension cannot verify.
 * Token decimals are never guessed (raw base units unless the instruction
 * itself carries them), accounts that come from address lookup tables are
 * labelled as such, and a parse failure is reported, not papered over.
 */

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}

export const PROGRAMS: Record<string, string> = {
  '11111111111111111111111111111111': 'System Program',
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'Token Program',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022 Program',
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: 'Associated Token Account',
  ComputeBudget111111111111111111111111111111: 'Compute Budget',
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: 'Memo',
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: 'Memo (v1)',
};

export interface SolanaInstructionSummary {
  program: string;
  programName: string | null;
  /** False if the extension cannot decode the instruction layout. */
  known: boolean;
  title: string;
  fields: Array<{ label: string; value: string }>;
}

export interface SolanaTxWarning {
  severity: 'danger' | 'caution';
  code: 'UNKNOWN_PROGRAM' | 'TOKEN_DELEGATE' | 'SET_AUTHORITY' | 'LOOKUP_TABLES' | 'NOT_SIGNER' | 'ADVANCE_NONCE';
  text: string;
}

export interface SolanaTxSummary {
  version: 'legacy' | 'v0';
  feePayer: string;
  signers: string[];
  instructions: SolanaInstructionSummary[];
  /** Lamports leaving `signer` through System transfers / account creation, as a decimal string. */
  solOutLamports: string;
  /** Priority fee ceiling from Compute Budget (limit × price), lamports; null if not set. */
  priorityFeeLamports: string | null;
  lookupTables: number;
  /** Accounts loaded across all v0 tables, including both writable and read-only slots. */
  lookupAccounts: number;
  warnings: SolanaTxWarning[];
}

class Reader {
  i = 0;
  constructor(private b: Uint8Array) {}
  u8(): number {
    if (this.i >= this.b.length) throw new Error('truncated transaction');
    return this.b[this.i++];
  }
  bytes(n: number): Uint8Array {
    if (this.i + n > this.b.length) throw new Error('truncated transaction');
    const out = this.b.subarray(this.i, this.i + n);
    this.i += n;
    return out;
  }
  shortvec(): number {
    let v = 0;
    for (let shift = 0; shift < 21; shift += 7) {
      const x = this.u8();
      // Solana compact-u16 has exactly one representation per value.
      if ((shift > 0 && x === 0) || (shift === 14 && x > 3)) throw new Error('bad length prefix');
      v |= (x & 0x7f) << shift;
      if (x < 0x80) return v;
    }
    throw new Error('bad length prefix');
  }
}

const le = (d: Uint8Array, off: number, len: number): bigint => {
  let v = 0n;
  for (let k = len - 1; k >= 0; k--) v = (v << 8n) | BigInt(d[off + k]);
  return v;
};

export const lamportsToSol = (l: bigint): string => {
  const whole = l / 1_000_000_000n;
  const frac = (l % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
};

/** Parse a complete legacy/v0 wire transaction. Signature slots may still be empty. */
export function parseSolanaWire(raw: Uint8Array) {
  if (raw.length > 1232) throw new Error('transaction exceeds the Solana packet size');
  const r = new Reader(raw);
  const slots = r.shortvec();
  if (!slots || slots > 127) throw new Error('invalid signature count');
  r.bytes(64 * slots);
  const messageOffset = r.i;
  const first = r.u8();
  if (first > 0x80) throw new Error('unsupported Solana message version');
  const v0 = first === 0x80;
  const numSigners = v0 ? r.u8() : first;
  const readonlySigned = r.u8();
  const readonlyUnsigned = r.u8();
  const keys: string[] = [];
  const nKeys = r.shortvec();
  if (slots !== numSigners || readonlySigned >= numSigners || numSigners + readonlyUnsigned > nKeys)
    throw new Error('invalid transaction header');
  for (let k = 0; k < nKeys; k++) keys.push(base58(r.bytes(32)));
  if (new Set(keys).size !== nKeys) throw new Error('duplicate static account');
  r.bytes(32); // recent blockhash
  const rawIxs: Array<{ pid: number; accts: number[]; data: Uint8Array }> = [];
  const nIx = r.shortvec();
  for (let n = 0; n < nIx; n++) {
    const pid = r.u8();
    // Top-level programs must be static and cannot be the fee payer.
    if (pid === 0 || pid >= nKeys) throw new Error('invalid program index');
    const accts = Array.from(r.bytes(r.shortvec()));
    rawIxs.push({ pid, accts, data: r.bytes(r.shortvec()) });
  }
  const lookupTables = v0 ? r.shortvec() : 0;
  let lookupAccounts = 0;
  const slotsSeen = new Set<string>();
  for (let i = 0; i < lookupTables; i++) {
    const table = base58(r.bytes(32));
    const writable = r.bytes(r.shortvec());
    const readonly = r.bytes(r.shortvec());
    if (!writable.length && !readonly.length) throw new Error('empty address lookup');
    lookupAccounts += writable.length + readonly.length;
    if (nKeys + lookupAccounts > 256) throw new Error('too many accounts for one-byte indices');
    for (const indices of [writable, readonly]) {
      for (const index of indices) {
        const slot = `${table}:${index}`;
        if (slotsSeen.has(slot)) throw new Error('duplicate address lookup');
        slotsSeen.add(slot);
      }
    }
  }
  if (r.i !== raw.length) throw new Error('trailing transaction bytes');
  for (const { accts } of rawIxs) {
    if (accts.some(index => index >= nKeys + lookupAccounts)) throw new Error('invalid account index');
  }
  return { messageOffset, v0, keys, signers: keys.slice(0, numSigners), rawIxs, lookupTables, lookupAccounts };
}

export type ParsedSolanaWire = ReturnType<typeof parseSolanaWire>;

/**
 * @param raw  full wire transaction as sent by the dApp or the validated result of parseSolanaWire
 * @param signer  the wallet's address — outflow and signer checks are relative to it
 */
export function summarizeSolanaTx(raw: Uint8Array | ParsedSolanaWire, signer: string): SolanaTxSummary {
  const { v0, keys, signers, rawIxs, lookupTables, lookupAccounts } =
    raw instanceof Uint8Array ? parseSolanaWire(raw) : raw;
  const key = (idx: number) => (idx < keys.length ? keys[idx] : `lookup-table account #${idx - keys.length + 1}`);
  const warnings: SolanaTxWarning[] = [];
  let solOut = 0n;
  let cuLimit: bigint | null = null;
  let cuPrice: bigint | null = null;

  const instructions = rawIxs.map(({ pid, accts, data: d }, index): SolanaInstructionSummary => {
    const program = key(pid);
    const programName = PROGRAMS[program] ?? null;
    const a = (n: number) => key(accts[n]);
    // Match the entire payload and at least the fixed accounts. Multisig
    // instructions may carry additional signers. Unrecognized shapes stay opaque.
    const matches = (length: number, minAccounts: number) => d.length === length && accts.length >= minAccounts;
    const out = (title: string, fields: Array<[string, string]> = []): SolanaInstructionSummary => ({
      program,
      programName,
      known: true,
      title,
      fields: fields.map(([label, value]) => ({ label, value })),
    });

    if (programName === 'System Program' && d.length >= 4) {
      const t = Number(le(d, 0, 4));
      if (
        t === 4 &&
        matches(4, 3) &&
        a(1) === 'SysvarRecentB1ockHashes11111111111111111111' &&
        signers.includes(a(2))
      ) {
        const authority = a(2);
        // An AdvanceNonceAccount later in the list can consume a nonce
        // but does not set the lifetime of the transaction being signed.
        warnings.push({
          severity: authority === signer ? 'caution' : 'danger',
          code: 'ADVANCE_NONCE',
          text:
            index === 0
              ? `A durable nonce can keep this signature valid until the nonce advances. The instruction lists ${authority} as the authority.`
              : `Advancing this nonce may invalidate other signed transactions. The instruction lists ${authority} as the authority.`,
        });
        return out('Advance durable nonce', [
          ['Nonce account', a(0)],
          ['Authority', authority],
        ]);
      }
      if (t === 2 && matches(12, 2)) {
        const lamports = le(d, 4, 8);
        if (a(0) === signer) solOut += lamports;
        return out('Send SOL', [
          ['Amount', `${lamportsToSol(lamports)} SOL`],
          ['From', a(0)],
          ['To', a(1)],
        ]);
      }
      if (t === 0 && matches(52, 2)) {
        const lamports = le(d, 4, 8);
        if (a(0) === signer) solOut += lamports;
        return out('Create account', [
          ['Funding', `${lamportsToSol(lamports)} SOL`],
          ['New account', a(1)],
          ['Owner program', base58(d.subarray(20, 52))],
        ]);
      }
      if (t === 1 && matches(36, 1))
        return out('Assign account to program', [
          ['Account', a(0)],
          ['Program', base58(d.subarray(4, 36))],
        ]);
    }

    if (programName === 'Token Program' || programName === 'Token-2022 Program') {
      const t = d[0];
      const amt = () => le(d, 1, 8).toString();
      if (t === 3 && matches(9, 3))
        return out('Send tokens', [
          ['Amount', `${amt()} (base units)`],
          ['From', a(0)],
          ['To', a(1)],
        ]);
      if (t === 12 && matches(10, 4))
        return out('Send tokens', [
          ['Amount', `${amt()} (${d[9]} decimals)`],
          ['Mint', a(1)],
          ['From', a(0)],
          ['To', a(2)],
        ]);
      if ((t === 4 && matches(9, 3)) || (t === 13 && matches(10, 4))) {
        const checked = t === 13;
        const delegate = checked ? a(2) : a(1);
        warnings.push({
          severity: 'danger',
          code: 'TOKEN_DELEGATE',
          text: `Lets ${delegate} spend tokens from ${a(0)} without asking you again.`,
        });
        return out('Approve token spender', [
          ['Spender', delegate],
          ['Up to', checked ? `${amt()} (${d[9]} decimals)` : `${amt()} (base units)`],
          ['Token account', a(0)],
        ]);
      }
      if (t === 5 && matches(1, 2)) return out('Revoke token spender', [['Token account', a(0)]]);
      if (t === 6 && ((d[2] === 0 && matches(3, 2)) || (d[2] === 1 && matches(35, 2)))) {
        warnings.push({ severity: 'danger', code: 'SET_AUTHORITY', text: `Changes who controls ${a(0)}.` });
        return out('Change authority', [
          ['Account', a(0)],
          ['New authority', d[2] === 0 ? 'None' : base58(d.subarray(3))],
        ]);
      }
      if (t === 9 && matches(1, 3))
        return out('Close token account', [
          ['Account', a(0)],
          ['Rent to', a(1)],
        ]);
      if ((t === 8 && matches(9, 3)) || (t === 15 && matches(10, 3)))
        return out('Burn tokens', [
          ['Amount', `${amt()}`],
          ['Account', a(0)],
        ]);
      if (t === 17 && matches(1, 1)) return out('Sync wrapped SOL', [['Account', a(0)]]);
      if ((t === 1 && matches(1, 4)) || (t === 16 && matches(33, 3)) || (t === 18 && matches(33, 2)))
        return out('Initialize token account', [['Account', a(0)]]);
    }

    if (programName === 'Associated Token Account' && (matches(0, 6) || (matches(1, 6) && d[0] <= 1))) {
      return out('Create token account', [
        ['For wallet', a(2)],
        ['Mint', a(3)],
      ]);
    }

    if (programName === 'Compute Budget') {
      if (d[0] === 2 && matches(5, 0)) {
        cuLimit = le(d, 1, 4);
        return out('Set compute limit', [['Units', cuLimit.toString()]]);
      }
      if (d[0] === 3 && matches(9, 0)) {
        cuPrice = le(d, 1, 8);
        return out('Set priority fee', [['Price', `${cuPrice} micro-lamports / unit`]]);
      }
    }

    if (programName?.startsWith('Memo')) {
      return out('Memo', [['Text', new TextDecoder('utf-8', { fatal: false }).decode(d)]]);
    }

    return {
      program,
      programName,
      known: false,
      title: programName
        ? `${programName} instruction with unverified effects`
        : 'App instruction with unverified effects',
      fields: [
        { label: 'Program', value: program },
        { label: 'Data', value: `${d.length} bytes` },
        { label: 'Accounts', value: String(accts.length) },
      ],
    };
  });

  const unknown = [...new Set(instructions.filter(i => !i.known).map(i => i.program))];
  if (unknown.length) {
    warnings.unshift({
      severity: 'danger',
      code: 'UNKNOWN_PROGRAM',
      text: `The extension cannot verify all effects of these instructions (${unknown.join(', ')}). They may move SOL or tokens beyond the amounts shown.`,
    });
  }
  if (lookupTables) {
    warnings.push({
      severity: 'caution',
      code: 'LOOKUP_TABLES',
      text: `The extension cannot verify ${lookupAccounts} loaded account${lookupAccounts === 1 ? '' : 's'} from ${lookupTables} address lookup table${lookupTables === 1 ? '' : 's'}.`,
    });
  }
  if (!signers.includes(signer)) {
    warnings.push({
      severity: 'caution',
      code: 'NOT_SIGNER',
      text: 'Your wallet is not listed as a signer of this transaction.',
    });
  }
  warnings.sort((x, y) => (x.severity === y.severity ? 0 : x.severity === 'danger' ? -1 : 1));

  const priority =
    cuLimit !== null && cuPrice !== null ? ((cuLimit as bigint) * (cuPrice as bigint) + 999_999n) / 1_000_000n : null;

  return {
    version: v0 ? 'v0' : 'legacy',
    feePayer: keys[0],
    signers,
    instructions,
    solOutLamports: solOut.toString(),
    priorityFeeLamports: priority === null ? null : priority.toString(),
    lookupTables,
    lookupAccounts,
    warnings,
  };
}
