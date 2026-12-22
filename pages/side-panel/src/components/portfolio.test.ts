import { describe, expect, it } from 'vitest';
import { ChainToNetworkId as networks } from '@extension/shared';
import {
  assetHolding,
  buildPortfolio,
  requiredFirmware,
  summarizeChain,
  type ChainAsset,
  type BalanceRow,
} from './portfolio';

const chain = (symbol: string): ChainAsset => ({
  networkId: networks[symbol],
  name: symbol,
  symbol,
  caip: networks[symbol] + '/slip44:0',
  isNative: true,
});
const balance = (symbol: string, qty = '0', valueUsd = '0'): BalanceRow => ({
  ...chain(symbol),
  balance: qty,
  valueUsd,
});
const catalog = ['OSMO', 'ZEC', 'HIVE', 'BTC', 'SOL', 'ETH', 'BASE'].map(chain);
const firmware = { major: 7, minor: 14, patch: 1 };
const none = new Set<string>();

describe('wallet assets', () => {
  it('keeps the ETH amount and price separate from two tokens with the same symbol', () => {
    const native = { ...balance('ETH', '1', '3000'), priceUsd: '3000' };
    const token = {
      ...native,
      symbol: 'USDC',
      name: 'USD Coin',
      caip: networks.ETH + '/erc20:one',
      isNative: false,
      token: true,
      balance: '237',
      priceUsd: '1',
      valueUsd: '237',
    };
    const other = { ...token, caip: networks.ETH + '/erc20:two', balance: '10', valueUsd: '5', priceUsd: '0.50' };
    const rows = [native, other, token, { ...token, networkId: networks.BASE }];
    expect(assetHolding(token, rows)).toEqual({ quantity: 237, value: 237, price: 1 });
    expect(assetHolding(other, rows)).toEqual({ quantity: 10, value: 5, price: 0.5 });
    expect(assetHolding({ ...native, caip: networks.ETH }, rows)).toEqual({ quantity: 1, value: 3000, price: 3000 });
    expect(assetHolding(token, [native, other])).toEqual({ quantity: null, value: null, price: 0 });
    expect(summarizeChain(native, [native, other, token])).toMatchObject({ quantity: 1, value: 3242, tokenCount: 2 });
  });

  it('shows only the selected account on detail, retaining the combined network total on Home', () => {
    const first = { ...balance('ETH', '1', '3000'), address: '0xAbC', priceUsd: '3000' };
    const second = { ...first, address: '0xDEF', balance: '2', valueUsd: '6000' };
    const selection = { ...chain('ETH'), address: '0xdef', accountIndex: 1 };
    expect(assetHolding(selection, [first, second])).toEqual({ quantity: 2, value: 6000, price: 3000 });
    expect(assetHolding(selection, [first, balance('ETH')])).toEqual({ quantity: null, value: null, price: 0 });
    expect(summarizeChain(first, [first, second])).toMatchObject({ quantity: 3, value: 9000 });
    expect(
      assetHolding({ ...chain('SOL'), address: 'AbC' }, [{ ...balance('SOL'), address: 'abc' }]).quantity,
    ).toBeNull();
    expect(
      assetHolding({ ...chain('BTC'), address: 'derived' }, [{ ...balance('BTC'), address: 'xpub' }]).quantity,
    ).toBe(0);
  });

  it('scopes Bitcoin holdings by path, including two Native Segwit accounts', () => {
    const paths = [0, 1].map(i => ({
      note: 'Bitcoin account ' + i + ' Native Segwit',
      script_type: 'p2wpkh',
      pubkey: 'fixture-key-' + i,
    }));
    const rows = paths.map((p, i) => ({ ...balance('BTC', String(i + 1), String((i + 1) * 10)), pubkey: p.pubkey }));
    const selection = { ...chain('BTC'), pubkeys: paths, note: paths[1].note, accountIndex: 1 };
    expect(assetHolding(selection, rows)).toMatchObject({ quantity: 2, value: 20 });
    expect(assetHolding(selection, rows.slice(0, 1))).toMatchObject({ quantity: null, value: null });
    expect(summarizeChain(selection, rows)).toMatchObject({ quantity: 3, value: 30 });
  });

  it('preserves an unavailable amount or price instead of borrowing a known zero', () => {
    const asset = chain('ETH');
    expect(assetHolding(asset, [])).toEqual({ quantity: null, value: null, price: 0 });
    expect(assetHolding(asset, [{ ...balance('ETH'), priceUnavailable: true }])).toMatchObject({
      quantity: 0,
      value: null,
    });
    expect(assetHolding(asset, [balance('ETH', '2')])).toMatchObject({ quantity: 2, value: null });
    expect(assetHolding(asset, [balance('ETH')])).toMatchObject({ quantity: 0, value: 0 });
  });

  it('shows every enabled, supported empty chain in a stable order independent of portfolio reply order', () => {
    const rows = catalog.map(c => balance(c.symbol));
    const p = buildPortfolio(catalog, rows, firmware, none);
    expect(p.visible.map(c => c.asset.symbol)).toEqual(['ETH', 'SOL', 'BTC', 'BASE', 'OSMO']);
    expect(p.visible.every(c => c.quantity === 0 && c.value === 0)).toBe(true);
    expect(p.total).toBe(0);
    expect(p.receiveAssets[0]).toEqual(chain('ETH'));
    expect(p.sendAsset.networkId).toBe(networks.ETH);
    expect(p.excluded).toEqual(new Set([networks.ZEC, networks.HIVE]));
  });

  it('keeps Receive available without fabricating a balance when the portfolio is unavailable', () => {
    const p = buildPortfolio(catalog, [], firmware, none);
    expect(p.total).toBeNull();
    expect(p.sendAsset).toBeUndefined();
    expect(p.receiveAssets.map(c => c.symbol)).toEqual(['ETH', 'SOL', 'BTC', 'BASE', 'OSMO']);
    expect(p.visible.every(c => c.quantity === null && c.value === null)).toBe(true);
    expect(summarizeChain(chain('SOL'), [balance('SOL', 'invalid')]).quantity).toBeNull();
  });

  it('uses the same visibility preference in Home, Receive and defaults without mutating the registry', () => {
    const custom = { ...chain('ETH'), networkId: 'eip155:998', caip: 'eip155:998/slip44:60' };
    const p = buildPortfolio(
      [...catalog, custom],
      [balance('ETH', '2', '6'), balance('SOL')],
      firmware,
      new Set([networks.ETH, custom.networkId]),
    );
    expect(p.visible.map(c => c.asset.networkId)).toEqual([networks.SOL, networks.BTC, networks.BASE, networks.OSMO]);
    expect(p.receiveAssets[0].symbol).toBe('SOL');
    expect(p.sendAsset.symbol).toBe('SOL');
    expect(p.total).toBe(6);
    expect(p.chains.at(-1)?.asset).toBe(custom);
    expect(buildPortfolio(catalog, [], firmware, new Set(Object.values(networks))).visible).toEqual([]);
  });

  it('sums accounts, counts a token once across accounts and prioritizes holdings with missing prices', () => {
    const token = { ...balance('SOL', '1', '4'), symbol: 'USDC', caip: networks.SOL + '/spl:test', isNative: false };
    const p = buildPortfolio(
      catalog,
      [
        balance('BTC', '0.1', '8'),
        balance('BTC', '0.2', '16'),
        balance('SOL'),
        token,
        token,
        { ...balance('OSMO', '0.00001'), priceUnavailable: true },
        balance('ETH'),
      ],
      firmware,
      none,
    );
    expect(p.visible.map(c => c.asset.symbol)).toEqual(['BTC', 'SOL', 'OSMO', 'ETH', 'BASE']);
    expect(p.visible[0].quantity).toBeCloseTo(0.3);
    expect(p.visible[1]).toMatchObject({ quantity: 0, tokenCount: 1, value: 8 });
    expect(p.visible[2]).toMatchObject({ quantity: 0.00001, value: null });
    expect(p.total).toBe(32);
    expect(p.receiveAssets).toContain(token);
    expect(summarizeChain(chain('SOL'), [token])).toMatchObject({ quantity: null, value: 4 });
  });

  it('keeps a funded unsupported network view-only and never passes a portfolio address as a native receive target', () => {
    const p = buildPortfolio(
      catalog,
      [balance('ZEC', '2', '8'), { ...balance('BTC', '1', '3'), address: 'xpub' } as BalanceRow],
      firmware,
      none,
    );
    expect(p.visible[0]).toMatchObject({ quantity: 2, required: '7.17.0' });
    expect(p.receiveAssets.some(a => a.symbol === 'ZEC')).toBe(false);
    expect(p.receiveAssets[0]).toEqual(chain('BTC'));
    expect(p.sendAsset.symbol).toBe('BTC');
  });

  it('respects firmware thresholds, including unknown versions', () => {
    expect(requiredFirmware(networks.ZEC, null)).toBe('7.17.0');
    expect(requiredFirmware(networks.ZEC, { major: 7, minor: 16, patch: 99 })).toBe('7.17.0');
    expect(requiredFirmware(networks.ZEC, { major: 7, minor: 17, patch: 0 })).toBeNull();
    expect(requiredFirmware(networks.HIVE, firmware)).toBe('7.15.0');
    expect(requiredFirmware(networks.HIVE, { major: 8, minor: 0, patch: 0 })).toBeNull();
    for (const id of [networks.SOL, networks.TON, networks.TRX]) {
      expect(requiredFirmware(id, firmware)).toBeNull();
      expect(requiredFirmware(id, { major: 7, minor: 13, patch: 9 })).toBe('7.14.0');
    }
    expect(requiredFirmware(networks.ETH, null)).toBeNull();
  });
});
