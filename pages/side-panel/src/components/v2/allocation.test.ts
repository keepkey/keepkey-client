import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChakraProvider } from '@chakra-ui/react';
import { ChainToNetworkId as networks, networkIdToIcon } from '@extension/shared';
import { networkLogo } from '../../styles/networkLogos';
import type { BalanceRow } from '../portfolio';
import PortfolioChart from './PortfolioChart';
import { allocationSlices, gridTiles, percentage, readView, views, type ChartView } from './allocation';

function token(symbol: string, valueUsd: number, networkId = networks.ETH): BalanceRow {
  return { symbol, name: symbol, networkId, caip: networkId + '/erc20:' + symbol, isNative: false, valueUsd };
}

function render(mode: ChartView, balances: BalanceRow[], total: number | null, networkId?: string) {
  return renderToStaticMarkup(
    createElement(
      ChakraProvider,
      null,
      createElement(PortfolioChart, {
        balances,
        total,
        networkId,
        loading: false,
        view: { mode, unsaved: false, choose: () => {} },
      }),
    ),
  );
}

describe('portfolio view', () => {
  it('defaults to the branded device and accepts only the five known choices', () => {
    expect(views.map(view => view.label)).toEqual(['3D KeepKey', 'Sandwich', 'Donut', 'Constellation', 'Square grid']);
    for (const view of views) expect(readView(view.id)).toBe(view.id);
    for (const invalid of [undefined, null, '', 'unknown', {}, 1]) expect(readView(invalid)).toBe('device');
    const home = render('device', [], null);
    expect(home).toContain('kk-device-wordmark');
    expect(home).not.toContain('kk-device-logo');
    expect(home).not.toContain('Show on KeepKey');
    expect(home).toContain('Balance unavailable');
  });

  it('uses the network rather than a token logo and never reveals a receive address on Home', () => {
    for (const network of [networks.ETH, networks.BASE, networks.SOL]) {
      const held = { ...token('USDC', 100, network), address: 'private-fixture-address' };
      const html = render('device', [held], 100, network);
      expect(html).toContain(networkLogo(network) ?? networkIdToIcon(network));
      expect(html).not.toContain('private-fixture-address');
      expect(html).not.toContain('kk-device-wordmark');
      expect(html).not.toContain('Show on KeepKey');
    }
  });

  it.each(views.slice(1))('offers $label at zero and has no made-up allocation for missing data', ({ id, label }) => {
    const empty = render(id, [], 0);
    expect(empty).toContain('Switch portfolio view, ' + label);
    expect(empty).toContain('Receive funds to see your allocation');
    expect(empty).not.toContain('data-allocation-asset');
    expect(render(id, [], null)).toContain('Allocation needs balances with prices');
    const full = render(id, [token('USDC', 200)], 200);
    expect(full).toContain('data-allocation-asset="asset:USDC"');
    expect(full).toContain('100.0%');
    expect(full).not.toContain('kk-device-hero');
  });
});

describe('portfolio allocation', () => {
  it('combines native balances across accounts and networks while preserving each chain subtotal', () => {
    const native = (symbol: string, valueUsd: number) => ({
      ...token(symbol, valueUsd, networks[symbol]),
      caip: networks[symbol] + '/slip44:60',
      isNative: true,
    });
    const rows = [native('BASE', 30), native('ETH', 50), native('ETH', 10), token('USDC', 10)];
    const [eth, usdc] = allocationSlices(rows);
    expect(eth).toMatchObject({
      label: 'ETH',
      offset: 0,
      share: 0.9,
      value: 90,
      parts: [
        { label: 'Ethereum', value: 60 },
        { label: 'Base', value: 30 },
      ],
    });
    expect(usdc).toMatchObject({ label: 'USDC', offset: 0.9, share: 0.1, value: 10 });
  });

  it('ignores missing prices and restricts asset decorations to trusted images and colors', () => {
    expect(allocationSlices([0, -1, NaN, Infinity].map(n => token('ABC', n)))).toEqual([]);
    const source = 'https://api.keepkey.info/coins/test.png';
    const [a, b] = allocationSlices([
      { ...token('ABC', 1), icon: 'https://example.invalid/track', color: 'url(untrusted)' } as BalanceRow,
      { ...token('DEF', 0.0001), icon: source },
    ]);
    expect(a.icon).toBeUndefined();
    expect(a.color).toMatch(/^#[a-f0-9]{6}$/i);
    expect(b.icon).toBe(source);
    expect(percentage(b.share)).toBe('<0.1%');
  });

  it('breaks down every remaining holding after the seven largest', () => {
    const rows = Array.from({ length: 10 }, (_, i) => token('T' + i, i + 1));
    const slices = allocationSlices(rows);
    expect(slices).toHaveLength(8);
    expect(slices[0].label).toBe('T9');
    expect(slices.at(-1)).toMatchObject({
      label: 'Other',
      value: 6,
      parts: [
        { label: 'T2', value: 3 },
        { label: 'T1', value: 2 },
        { label: 'T0', value: 1 },
      ],
    });
    expect(slices.reduce((sum, slice) => sum + slice.value, 0)).toBe(55);
    expect(allocationSlices(rows.slice(0, 8)).at(-1)?.label).toBe('T0');
  });

  it('fills the grid once, without overlap, using the same proportions as the other charts', () => {
    expect(gridTiles([])).toEqual([]);
    for (const values of [[1], [1, 1], [80, 10, 10], [6, 1, 5, 3, 2, 4, 1, 1], [1e7, 1, 0.001, 0.0001]]) {
      const slices = allocationSlices(values.map((v, i) => token('T' + i, v)));
      const tiles = gridTiles(slices);
      expect(tiles).toHaveLength(slices.length);
      let offset = 0;
      for (const [i, tile] of tiles.entries()) {
        const { x, y, width, height, item } = tile;
        expect(item.offset).toBeCloseTo(offset, 10);
        expect(x >= 0 && y >= 0 && width > 0 && height > 0).toBe(true);
        expect(x + width).toBeLessThanOrEqual(320 + 1e-10);
        expect(y + height).toBeLessThanOrEqual(132 + 1e-10);
        expect((width * height) / (320 * 132)).toBeCloseTo(item.share, 10);
        for (const b of tiles.slice(i + 1)) {
          const dx = Math.min(x + width, b.x + b.width) - Math.max(x, b.x);
          const dy = Math.min(y + height, b.y + b.height) - Math.max(y, b.y);
          expect(Math.min(dx, dy)).toBeLessThanOrEqual(1e-10);
        }
        offset += item.share;
      }
      expect(offset).toBeCloseTo(1, 10);
    }
  });
});
