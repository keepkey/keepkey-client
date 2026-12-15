/**
 * Offline reference cases for docs/handoffs/firmware-swap-review-20261214.md.
 * No signing code. Synthetic facts below represent the OUTPUT of a trusted
 * device decoder. Never take these from a dApp, RPC response or simulation.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { renderRequestDetails } from '../../../../pages/side-panel/src/approval/other/RequestDetailsCard.render';
import { jupiterPreview, type VaultSolanaDecode } from './solanaJupiterPreview';
import { parseSolanaWire, summarizeSolanaTx, type ParsedSolanaWire } from './solanaTxSummary';

// Public, signature-free mainnet message, slot 463060430. From KeepKey firmware
// 617ea9593 unittests/firmware/solana_real_vectors.h (kJupiterSolUsdcV0Hex).
const jupiter = Buffer.from(
  '800100091143af0006aca4533038866a1015ba1c38f9a6996ae5796bc2478828250b8f2f60769ff54c7cef10de6fd781aa4736efb4b6e601c877076c21ecc587f8fed340adb608a3d6dad60a1ee96ff7053e5162ef24c18aefdd4d0247112743147048b684edf1b6fa21f7b798161adaafbf691201ebaf1313f6e8a5de33a784529ff9af3e04783126072f42a9cd66add18d1b87bb310bf5830bccf55f6a2df17c011cd40cd0999af5ac90ed72537aeaea4ef5048c1c8e2f7fb2d34ec5a5e748f5bbf3b78bf18eae3ec0417c9354d858b918719637454f191dc66b43bff93023c9a87097cceb20f3bc396099067401ccbe4cb7a40b618749c2142713e97482f17daf8f0cb00306466fe5211732ffecadba72c39be7bc8ce5bbc5f7126b2c439b3a400000008c97258f4e2489f1bb3d1029148e0d830b5a1399daff1084048e7bd8dbe9f859000000000000000000000000000000000000000000000000000000000000000006ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a90479d55bf231c06eee74c56ece681507fdb1b2dea3f48e5102b1cda256bc138f140c09c3886c1c6a844f32931bcf04aac3178519b1c0fe53d4ff2a710eb4de3cb43ffa27f5d7f64a74c09b1f295879de4b09ab36dfc9dd514b321aa7b38ce5e8be939a8309f56407187fff30ac54b169498be99f6d8e1bfd4244680cd4f7d1e20436b7dea1e6d6556d85e7981663cccef16234d63541369a0bceaddb5a60e74874bc266537f1e93b95c448913c4cee4b21d7d07c9899a7d87f2500c72d23c7c3080800050289d4040008000903561e00000000000009060001002b0a0b01010a0200010c0200000027415702000000000b0101011109060002002c0a0b01010c4c0d00010304022b2c0b0b0e0c331603051718191a1b1c1d1e1f0d340b0c0c350b36370d032021052223380d392403052526270b0628292a0c2d0d2e1105041213140b2f30312c3215070f100c37d19853937cfed8e901274157020000000035a639000000000064000000000004000000134709000303730c00031a561100039c102703040b03010000010904a472ae1832a0b033bdefb1103ce96a03b57105247f946b7aeededcd4b7d71a16059195999a9b082a06968f4a049293ba20c9530cf10afc52919675223a154adac9743de281c6d6e1198f90170633bd0aefebf3edf5f1eaecf4e802f2e95abd217dfcec25e8ce49d27509041243202cbccb676544b18e9b68b38a572e63040903040603050802e2aef692e0c70672d4ac7172118ac9167fbbc09c992e9d9051b49a4e778bf0de07292e2d262f3023022724',
  'hex',
);

describe('Jupiter v0 review baseline', () => {
  const wire = Buffer.concat([Buffer.of(1), Buffer.alloc(64), jupiter]);
  const parsed = parseSolanaWire(wire);
  const summary = summarizeSolanaTx(parsed, parsed.signers[0]);

  it('keeps both warning classes even when the native wrap amount can be read', () => {
    expect(createHash('sha256').update(jupiter).digest('hex')).toBe(
      '940b7f1a71917c56fe5571973559d77dadcb26cee646c5380500f8cc31a64f65',
    );
    expect(summary.version).toBe('v0');
    expect(summary.instructions).toHaveLength(8);
    expect(summary.lookupTables).toBe(4);
    expect(summary.solOutLamports).toBe('39272743');
    expect(summary.warnings.map(w => w.code)).toEqual(['UNKNOWN_PROGRAM', 'LOOKUP_TABLES']);
  });

  it('exceeds the certified account limit even though the expanded key list fits', () => {
    expect(summary.lookupAccounts).toBe(41);
    expect(summary.lookupAccounts).toBeGreaterThan(8); // Desktop 1.7.7 and firmware 617ea9593
    expect(parsed.keys.length + summary.lookupAccounts).toBeLessThanOrEqual(64);
  });
});

// Vault 1.7.7 solana-jupiter.ts decodes this vector as sharedAccountsRouteV2.
// Only the roles used by the preview are reproduced. Both mints come from
// __tests__/fixtures/solana/jupiter-v0-lookup-tables.json in that release.
function vaultDecode(wire: ParsedSolanaWire): VaultSolanaDecode {
  const instructions: NonNullable<VaultSolanaDecode['solanaDecoded']>['instructions'] = wire.rawIxs.map(ix => ({
    programId: wire.keys[ix.pid],
    status: 'known',
    args: [],
    accounts: ix.accts.map(k => ({ pubkey: wire.keys[k] ?? '' })),
  }));
  const ix = instructions[6];
  ix.instructionName = 'sharedAccountsRouteV2';
  ix.args = Object.entries({
    inAmount: '39272743',
    quotedOutAmount: '3778101',
    slippageBps: '100',
    platformFeeBps: '0',
    positiveSlippageBps: '0',
    route: 'Meteora, TokenSwap, RaydiumClmm, ByrealDynamicV3',
  }).map(([name, value]) => ({ name, value }));
  ix.accounts[1].label = 'userTransferAuthority';
  ix.accounts[5].label = 'destinationTokenAccount';
  ix.accounts[6] = { label: 'sourceMint', pubkey: 'So11111111111111111111111111111111111111112' };
  ix.accounts[7] = { label: 'destinationMint', pubkey: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' };
  return {
    solanaDecoded: { version: 'v0', staticAccountCount: 17, instructions, maxNetworkFeeLamports: '5500' },
    requiresBlindSigningConsent: true,
  };
}

describe('BEX Jupiter quote preview', () => {
  const parse = () => parseSolanaWire(Buffer.concat([Buffer.of(1), Buffer.alloc(64), jupiter]));
  const render = (wire: ParsedSolanaWire, vault: VaultSolanaDecode, type = 'solana_signTransaction') =>
    renderRequestDetails({
      type,
      unsignedTx: { kind: 'solana', ...vault },
      solanaTx: summarizeSolanaTx(wire, wire.signers[0]),
      jupiterPreview: jupiterPreview(wire, wire.signers[0], vault),
    });

  it.each(['solana_signTransaction', 'solana_signAndSendTransaction'])(
    'keeps the warnings with the quote on %s',
    type => {
      const wire = parse();
      const html = render(wire, vaultDecode(wire), type);
      for (const text of [
        'Jupiter swap · instruction 7 of 8',
        '0.039272743 wSOL',
        'Quoted output',
        '3.778101 USDC',
        '1%',
        'The minimum is unverified',
        'Vault used address lookups',
        '41 loaded accounts',
        'possible blind signing',
        'cannot verify all effects',
        'Direct SOL debits',
        '0.0000055 SOL',
        'Close token account',
        'DFaqrL42urUyHt3hCHAhwi6kzcSPBTasQnCJY9Rqw1Rd',
      ])
        expect(html).toContain(text);
      expect(html).not.toContain('SOL you send');
    },
  );

  it('distinguishes exact output and preserves full raw precision for unknown mints', () => {
    const wire = parse();
    const vault = vaultDecode(wire);
    const decoded = vault.solanaDecoded!.instructions[6];
    decoded.instructionName = 'sharedAccountsExactOutRouteV2';
    decoded.args[0].name = 'outAmount';
    decoded.args[1] = { name: 'quotedInAmount', value: '9007199254740993' };
    decoded.accounts[6].pubkey = 'BqtZ8PRQywD9Z5xXeB5112wtPG3xtj7TqF56hroicGjX';
    const data = wire.rawIxs[6].data;
    data.set(Buffer.from('3560e5cad8bbfa18', 'hex'));
    new DataView(data.buffer, data.byteOffset).setBigUint64(17, 9007199254740993n, true);
    const html = render(wire, vault);
    expect(html).toContain('9007199254740993 base units');
    expect(html).toContain('39.272743 USDC');
    expect(html).toContain('Quoted input');
    expect(html).toContain('The maximum is unverified');
    expect(html).not.toContain('Quoted output');
  });

  it('omits a non-shared route with an additional payout account', () => {
    const wire = parse();
    const vault = vaultDecode(wire);
    const ix = wire.rawIxs[6];
    const decoded = vault.solanaDecoded!.instructions[6];
    // Reuse the plan and amounts with the V2 non-shared account layout.
    ix.data = Buffer.concat([Buffer.from('bb64facc31c4af14', 'hex'), ix.data.subarray(9)]);
    decoded.instructionName = 'routeV2';
    const order = [1, 2, 5, 6, 7, 8, 9];
    ix.accts = [...order.map(i => ix.accts[i]), ix.pid, ...ix.accts.slice(10)];
    decoded.accounts = [
      ...order.map(i => decoded.accounts[i]),
      { label: 'destinationTokenAccount', pubkey: decoded.programId },
      ...decoded.accounts.slice(10),
    ];
    decoded.accounts[2].label = 'userDestinationTokenAccount';
    expect(jupiterPreview(wire, wire.signers[0], vault)?.input).toBe('39272743');
    ix.accts[7] = ix.accts[1];
    decoded.accounts[7].pubkey = decoded.accounts[1].pubkey;
    expect(jupiterPreview(wire, wire.signers[0], vault)).toBeUndefined();
  });

  it('omits the preview when Vault cannot match the instruction, terms, accounts or plan', () => {
    const wire = parse();
    const owner = wire.signers[0];
    for (const patch of [
      { note: 'trailing bytes' },
      { status: 'unknown-program' },
      { programId: owner },
      { instructionName: 'routeWithTokenLedger' },
      { args: [] },
      { accounts: [] },
    ]) {
      const vault = vaultDecode(wire);
      Object.assign(vault.solanaDecoded!.instructions[6], patch);
      expect(jupiterPreview(wire, owner, vault)).toBeUndefined();
    }
    const vault = vaultDecode(wire);
    const ix = vault.solanaDecoded!.instructions[6];
    ix.accounts[5].pubkey = owner;
    expect(jupiterPreview(wire, owner, vault)).toBeUndefined();
    expect(jupiterPreview(wire, wire.keys[2], vaultDecode(wire))).toBeUndefined();
    wire.rawIxs[6].data[9] ^= 1;
    expect(jupiterPreview(wire, owner, vaultDecode(wire))).toBeUndefined();
    wire.rawIxs[6].data[9] ^= 1;
    wire.rawIxs.push(wire.rawIxs[6]);
    expect(jupiterPreview(wire, owner, vaultDecode(wire))).toBeUndefined();
  });

  it('shows unresolved lookups or failed decode without claiming a quote or zero outflow', () => {
    const wire = parse();
    const vault = vaultDecode(wire);
    vault.solanaDecoded!.altResolutionIncomplete = true;
    const html = render(wire, vault);
    expect(html).toContain('Vault could not resolve');
    expect(html).not.toContain('Network fee (max)');
    expect(html).not.toContain('Jupiter swap');
    wire.rawIxs = [wire.rawIxs[6]];
    const failed = render(wire, { solanaDecodeError: 'unavailable' });
    expect(failed).toContain('Vault could not decode');
    expect(failed).not.toContain('Direct SOL debits');
    expect(failed).not.toContain('SOL you send');
    expect(failed).not.toContain('trust this site');
  });
});

// A deliberately small subset of sRFC 41. Require one continuous path of
// exact amounts through fresh signer-owned temporary accounts. No symbolic
// balances, side payments or unrecognized instructions can be elided.
type Port = { account: string; mint: string; units: bigint };
type Flow = { kind: 'fund' | 'wrap' | 'swap'; input: Port; output: Port };
type Fact =
  | Flow
  | { kind: 'create'; account: string; owner: string; fresh: boolean }
  | { kind: 'close'; account: string; refund: string }
  | { kind: 'unknown' };

function reduceVerifiedFlow(facts: Fact[], signer: string) {
  const temporary = new Set<string>();
  const consumed = new Set<string>();
  let debit: Port | undefined;
  let credit: Port | undefined;
  let swapped = false;
  for (const f of facts) {
    if (f.kind === 'unknown') return null;
    if (f.kind === 'create') {
      if (!f.fresh || f.owner !== signer || f.account === signer || temporary.has(f.account) || consumed.has(f.account))
        return null;
      temporary.add(f.account);
      continue;
    }
    if (f.kind === 'close') {
      if (f.refund !== signer || !consumed.has(f.account) || !temporary.delete(f.account)) return null;
      continue;
    }
    const { input, output } = f;
    if (swapped || input.units <= 0n || output.units <= 0n) return null;
    if (credit) {
      if (input.account !== credit.account || input.mint !== credit.mint || input.units !== credit.units) return null;
      if (!temporary.has(input.account) || consumed.has(input.account)) return null;
      if (input.account !== output.account) consumed.add(input.account);
    } else if (input.account !== signer) return null;
    if (f.kind === 'swap') {
      // Synthetic exact-in route. The decoder supplies a guaranteed net
      // minimum to the signer's verified destination, never a price estimate.
      if (output.account !== signer || input.mint === output.mint) return null;
      swapped = true;
    } else {
      if (!temporary.has(output.account) || consumed.has(output.account) || input.units !== output.units) return null;
      if (f.kind === 'fund' && (input.mint !== output.mint || input.account === output.account)) return null;
      if (f.kind === 'wrap' && (input.mint !== 'SOL' || output.mint !== 'WSOL' || input.account !== output.account))
        return null;
    }
    debit ??= input;
    credit = output;
  }
  return swapped && temporary.size === 0 ? { debit, minimumCredit: credit } : null;
}

describe('compact review reference, exact-in', () => {
  // Aliases represent verified identities, not token symbols or account labels.
  const pay = { account: 'owner', mint: 'SOL', units: 500000000n };
  const funded = { ...pay, account: 'temporary' };
  const wrapped = { ...funded, mint: 'WSOL' };
  const receive = { account: 'owner', mint: 'USDC', units: 70000000n };
  const create = { kind: 'create', account: 'temporary', owner: 'owner', fresh: true } as const;
  const fund = { kind: 'fund', input: pay, output: funded } as const;
  const wrap = { kind: 'wrap', input: funded, output: wrapped } as const;
  const swap = { kind: 'swap', input: wrapped, output: receive } as const;
  const close = { kind: 'close', account: 'temporary', refund: 'owner' } as const;
  const review = (...facts: Fact[]) => reduceVerifiedFlow(facts, 'owner');

  it('derives the same terms for a direct swap and a fully accounted wrap path', () => {
    const expected = { debit: pay, minimumCredit: receive };
    expect(review({ ...swap, input: pay })).toEqual(expected);
    expect(review(create, fund, wrap, swap, close)).toEqual(expected);
  });

  it('keeps the fallback for unverified accounts, refunds and unrelated writes', () => {
    expect(review({ ...create, fresh: false }, fund, wrap, swap, close)).toBeNull();
    expect(review({ ...create, owner: 'other' }, fund, wrap, swap, close)).toBeNull();
    expect(review(create, fund, wrap, swap, { ...close, refund: 'other' })).toBeNull();
    expect(review(create, fund, { kind: 'unknown' }, wrap, swap, close)).toBeNull();
    expect(review(create, fund, wrap, swap)).toBeNull();
    expect(review(create, fund, wrap, swap, swap, close)).toBeNull();
    expect(review(create, fund, wrap, { ...swap, output: { ...receive, account: 'other' } }, close)).toBeNull();
  });

  it('rejects mismatched junctions and missing minimums', () => {
    for (const change of [{ account: 'other' }, { units: 1n }, { mint: 'other' }]) {
      expect(review(create, fund, wrap, { ...swap, input: { ...wrapped, ...change } }, close)).toBeNull();
    }
    expect(review(create, fund, wrap, { ...swap, output: { ...receive, units: 0n } }, close)).toBeNull();
  });
});

// A necessary byte invariant, never sufficient authorization. This particular
// fixture is ineligible for delayed signing (uncertified LUTs). The exercise
// checks the commitment boundary without changing or signing a real order.
describe('post-review blockhash replacement boundary', () => {
  const digest = (message: Buffer) => createHash('sha256').update(message).digest('hex');
  const offset = 5 + 32 * jupiter[4]; // v0 fixture, single-byte account count
  const outsideHash = (m: Buffer) => digest(Buffer.concat([m.subarray(0, offset), m.subarray(offset + 32)]));
  const original = outsideHash(jupiter);
  const refreshed = Buffer.from(jupiter);
  refreshed.fill(42, offset, offset + 32);

  it('requires new exact-message evidence even for a blockhash-only change', () => {
    expect(offset).toBe(549);
    expect(outsideHash(refreshed)).toBe(original);
    expect(digest(refreshed)).not.toBe(digest(jupiter));
  });

  it('detects every single-byte change outside the blockhash, including lookup indexes', () => {
    let missed = 0;
    for (let i = 0; i < refreshed.length; i++) {
      if (i >= offset && i < offset + 32) continue;
      const changed = Buffer.from(refreshed);
      changed[i] ^= 1;
      if (outsideHash(changed) === original) missed++;
    }
    expect(missed).toBe(0);
    expect(outsideHash(refreshed.subarray(0, -1))).not.toBe(original);
    expect(outsideHash(Buffer.concat([refreshed, Buffer.of(0)]))).not.toBe(original);
  });
});
