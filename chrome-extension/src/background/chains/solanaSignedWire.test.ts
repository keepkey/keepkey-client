import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { assertSolanaSignedWire } from './solanaSignedWire';

// Offline Ed25519 vectors from Node's crypto module. Both messages contain
// only a "qa" memo and an all-zero blockhash. No accounts or keys are needed.
const payer = Buffer.from('CKN0ce2FUtyNLzlR6q6U8nM38FyOrHDvN4YWzetaWes=', 'base64');
const wallet = Buffer.from('mOMwsHIeRpZxO/3t4Z4CWZQ65PhnTGxudGum9d4hQJI=', 'base64');
const memo = base58.decode('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const empty = Buffer.alloc(64);
const legacy = Buffer.concat([Buffer.of(1, 0, 1, 2), payer, memo, Buffer.alloc(32), Buffer.of(1, 1, 0, 2, 0x71, 0x61)]);
const v0 = Buffer.concat([
  Buffer.of(0x80, 2, 0, 1, 3),
  payer,
  wallet,
  memo,
  Buffer.alloc(32),
  Buffer.of(1, 2, 0, 2, 0x71, 0x61, 0),
]);
const legacySig = Buffer.from(
  'PIGDulle/tD6h4SjBRu5rkGuE+1FFWg+T0+o2l3YnTe6KYVcoKx4L+BlsPs6C+XsvzHy4fFVbPKh4KcKsaRADQ==',
  'base64',
);
const payerSig = Buffer.from(
  'TijFVS8An+L/GHTDrx4O2AQzKFACqlydHpGY6PQMJsoEZu0mSzDFppoUA9nChg2B8herQhxfRdnsnNHsJsHjDQ==',
  'base64',
);
const walletSig = Buffer.from(
  'bY0lkIR5S+kpDigSXIz52WdMzLuQ7136sw5OAzScodWyJVMQwpldpuSiBF2irybBSwMist5WubJVNOdLfAbgAg==',
  'base64',
);
const wire = (message: Buffer, ...slots: Buffer[]) => Buffer.concat([Buffer.of(slots.length), ...slots, message]);
const owner = base58.encode(wallet);

describe('Solana signing response', () => {
  it('verifies a legacy signature and the wallet in the second slot of a sponsored v0 transaction', async () => {
    await assertSolanaSignedWire(wire(legacy, empty), wire(legacy, legacySig), base58.encode(payer), true);
    await assertSolanaSignedWire(wire(v0, payerSig, empty), wire(v0, payerSig, walletSig), owner, true);
  });

  it('allows an empty sponsor slot only for sign-only', async () => {
    const original = wire(v0, empty, empty);
    const signed = wire(v0, empty, walletSig);
    await assertSolanaSignedWire(original, signed, owner, false);
    await expect(assertSolanaSignedWire(original, signed, owner, true)).rejects.toThrow(/Missing/);
  });

  it('rejects absent, missing and wrong signers, including invalid cosignatures before broadcast', async () => {
    const original = wire(v0, payerSig, empty);
    await expect(assertSolanaSignedWire(original, original, owner, false)).rejects.toThrow(/Missing/);
    await expect(assertSolanaSignedWire(original, wire(v0, payerSig, payerSig), owner, false)).rejects.toThrow(
      /Invalid/,
    );
    await expect(assertSolanaSignedWire(original, original, base58.encode(memo), false)).rejects.toThrow(/signer/);
    await expect(
      assertSolanaSignedWire(wire(v0, legacySig, empty), wire(v0, legacySig, walletSig), owner, true),
    ).rejects.toThrow(/Invalid/);
  });

  it('rejects any change outside the selected signature, even a valid new cosignature', async () => {
    const original = wire(v0, empty, empty);
    const signed = wire(v0, empty, walletSig);
    const messageOffset = 1 + 2 * 64;
    const blockhash = messageOffset + 5 + 3 * 32;
    for (const index of [0, messageOffset, blockhash, blockhash + 31, signed.length - 2, signed.length - 1]) {
      const altered = Buffer.from(signed);
      altered[index] ^= 1;
      await expect(assertSolanaSignedWire(original, altered, owner, false)).rejects.toThrow(/differs/);
    }
    for (const altered of [
      wire(v0, payerSig, walletSig),
      signed.subarray(0, -1),
      Buffer.concat([signed, Buffer.of(0)]),
    ]) {
      await expect(assertSolanaSignedWire(original, altered, owner, false)).rejects.toThrow(/differs/);
    }
  });
});
