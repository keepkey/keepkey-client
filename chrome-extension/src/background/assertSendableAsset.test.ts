import { describe, expect, it } from 'vitest';
import { assertSendableAsset } from './assertSendableAsset';

describe('extension Send asset guard', () => {
  it('refuses a token on chains whose send would move the native coin instead', () => {
    for (const [chain, caip] of [
      ['mayachain', 'cosmos:mayachain-mainnet-v1/denom:maya'],
      ['ton', 'ton:-239/jetton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'],
    ]) {
      expect(() => assertSendableAsset(chain, caip)).toThrow(/Nothing was signed/);
    }
  });

  it('allows native coins, Tron tokens and Desktop-built Solana tokens', () => {
    expect(() =>
      assertSendableAsset(
        'solana',
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      ),
    ).not.toThrow();
    expect(() => assertSendableAsset('solana', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501')).not.toThrow();
    expect(() => assertSendableAsset('ethereum', 'eip155:8453/slip44:60')).not.toThrow();
    expect(() => assertSendableAsset('tron', 'tron:0x2b6653dc/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).not.toThrow();
    expect(() => assertSendableAsset('bitcoin', undefined)).not.toThrow();
  });
});
