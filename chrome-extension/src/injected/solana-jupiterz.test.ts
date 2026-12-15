import { base58, base64 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeepKeySolanaProvider } from './solana-provider';
import { KeepKeySolanaWallet } from './solana-wallet-standard';
import { fixtures } from '../background/chains/fixtures/jupiterz.json';

const expiry = Date.UTC(2030, 0, 1);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(expiry - 50_000);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function transport(change?: (bytes: Uint8Array, n: number) => void) {
  let signs = 0;
  return vi.fn((method: string, params: any[], chain: string, callback: (err: any, result?: any) => void) => {
    expect(chain).toBe('solana');
    if (method === 'solana_connect') return callback(null, fixtures[0].taker);
    if (method === 'solana_getAccounts') return callback(null, [{ address: fixtures[0].taker }]);
    expect(method).toBe('solana_signTransaction');
    const f = fixtures.find(f => f.request.raw_tx === base64.encode(Uint8Array.from(params[0])))!;
    expect(params[1].accountAddress).toBe(f.taker);
    const signed = base64.decode(f.expected.serializedTx);
    change?.(signed, ++signs);
    callback(null, Array.from(signed));
  });
}
function versioned(f: (typeof fixtures)[number]) {
  const wire = base64.decode(f.request.raw_tx);
  const keys = [f.maker, f.taker].map(address => ({ toBase58: () => address }));
  return {
    version: 0,
    message: { staticAccountKeys: keys },
    serialize: () => wire.slice(),
    addSignature: vi.fn((key: (typeof keys)[number], sig: Uint8Array) => {
      wire.set(sig, 1 + 64 * keys.indexOf(key));
    }),
  };
}
describe('Browser-facing JupiterZ providers', () => {
  for (const f of fixtures) {
    it(
      f.direction + ' maker ' + f.makerSigned + ' attaches only the wallet signature to the original object',
      async () => {
        const client = new KeepKeySolanaProvider(transport());
        const tx = versioned(f);
        expect(await client.signTransaction(tx)).toBe(tx);
        expect(tx.addSignature).toHaveBeenCalledOnce();
        expect(tx.addSignature).toHaveBeenCalledWith(
          tx.message.staticAccountKeys[1],
          base64.decode(f.expected.signature),
        );
        expect(base64.encode(tx.serialize())).toBe(f.expected.serializedTx);
      },
    );
  }
  it('Wallet Standard returns byte-exact signed arrays for all four orders', async () => {
    const client = new KeepKeySolanaWallet(transport());
    const {
      accounts: [account],
    } = await client.features['standard:connect'].connect();
    const inputs = fixtures.map(f => ({
      transaction: base64.decode(f.request.raw_tx),
      chain: 'solana:mainnet',
      account,
    }));
    const out = await client.features['solana:signTransaction'].signTransaction(...inputs);
    expect(out.map(x => base64.encode(x.signedTransaction))).toEqual(fixtures.map(f => f.expected.serializedTx));
    expect(inputs.map(x => base64.encode(x.transaction))).toEqual(fixtures.map(f => f.request.raw_tx));
  });
  it('Wallet Standard sign and send returns the maker transaction id', async () => {
    const f = fixtures[1],
      txid = base64.decode(f.expected.serializedTx).slice(1, 65);
    const client = new KeepKeySolanaWallet((method, params, chain, cb) => {
      if (method === 'solana_signAndSendTransaction') {
        expect(params[1]).toEqual({ accountAddress: f.taker, chain: 'solana:mainnet' });
        cb(null, base58.encode(txid));
      } else transport()(method, params, chain, cb);
    });
    const {
      accounts: [account],
    } = await client.features['standard:connect'].connect();
    const out = await client.features['solana:signAndSendTransaction'].signAndSendTransaction({
      account,
      chain: 'solana:mainnet',
      transaction: base64.decode(f.request.raw_tx),
    });
    expect(out[0].signature).toEqual(txid);
  });
  it.each([1, 65, 540])('rejects a modified reply at offset %s', async offset => {
    const client = new KeepKeySolanaProvider(
      transport(wire => {
        wire[offset] ^= 1;
      }),
    );
    const tx = versioned(fixtures[1]);
    await expect(client.signTransaction(tx)).rejects.toThrow();
    expect(tx.addSignature).not.toHaveBeenCalled();
  });
  it('expired batch changes no original transaction', async () => {
    const client = new KeepKeySolanaProvider(
      transport((_, n) => {
        if (n === 2) vi.mocked(Date.now).mockReturnValue(expiry);
      }),
    );
    const list = fixtures.slice(0, 2).map(versioned);
    await expect(client.signAllTransactions(list)).rejects.toThrow('expired');
    for (const tx of list) expect(tx.addSignature).not.toHaveBeenCalled();
  });
});
