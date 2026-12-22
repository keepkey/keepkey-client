import { describe, expect, it } from 'vitest';
import { ethSwapAmounts, readEthFunding } from './swapFunding';

const funding = { balance: '0.0171', address: '0x' + 'ab'.repeat(20), accountIndex: 2, swapReserve: '0.00045' };

describe('Ethereum swap funding', () => {
  it('uses a single matching account, including checksummed addresses', () => {
    expect(readEthFunding(funding, 2, '0x' + 'Ab'.repeat(20))).toEqual(funding);
    expect(readEthFunding(funding, 0)).toBeNull();
    expect(readEthFunding(funding, 2, '0x' + 'cd'.repeat(20))).toBeNull();
  });
  it('keeps RPC errors and malformed numbers distinct from a confirmed zero balance', () => {
    expect(readEthFunding({ ...funding, balance: '0' }, 2)?.balance).toBe('0');
    expect(readEthFunding({ ...funding, balance: '0', error: 'offline' }, 2)).toBeNull();
    expect(readEthFunding({ ...funding, balance: '-1' }, 2)).toBeNull();
    expect(readEthFunding({ ...funding, swapReserve: '0' }, 2)).toBeNull();
  });
  it('reserves gas on Max and keeps the exact decimal value for manual entry', () => {
    expect(ethSwapAmounts(funding, '.01665')).toEqual({
      max: '0.01665',
      half: '0.00855',
      invalid: false,
      tooHigh: false,
    });
    expect(ethSwapAmounts(funding, '0.016650000000000001').tooHigh).toBe(true);
    expect(ethSwapAmounts(funding, '0.0171').tooHigh).toBe(true);
  });
  it('prevents a partial deposit even if the quoted input alone fits', () => {
    expect(ethSwapAmounts({ ...funding, balance: '0.01660011057229376' }, '0.0166')).toMatchObject({
      max: '0.01615011057229376',
      tooHigh: true,
    });
  });
  it('blocks an unaffordable repeat and never rounds the shortcuts up by a wei', () => {
    expect(ethSwapAmounts({ ...funding, balance: '0.000387000000000001' }, '0.0166')).toMatchObject({
      max: '0',
      half: '0.0001935',
      tooHigh: true,
    });
    expect(ethSwapAmounts({ ...funding, balance: '1.000000000000000001' }, '').max).toBe('0.999550000000000001');
  });
  it.each(['0.1000000000000000001', '0.5.1', '-1', '1e-7', 'Infinity'])('rejects %s before a quote', amount => {
    expect(ethSwapAmounts(funding, amount).invalid).toBe(true);
  });
});
