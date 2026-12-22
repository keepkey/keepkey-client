import { assetTicker, groupAllocationByAsset } from '@extension/shared';
import { colorForSymbol } from '../../styles/assetColor';
import { getChainDisplayName } from '../chainDisplay';
import type { BalanceRow } from '../portfolio';

export const VIEW_KEY = 'keepkey-portfolio-view';
export const views = [
  { id: 'device', label: '3D KeepKey', description: 'Device with the active chain logo' },
  { id: 'stack', label: 'Sandwich', description: 'Stacked bar by portfolio share' },
  { id: 'donut', label: 'Donut', description: 'Slices with percentages' },
  { id: 'orbital', label: 'Constellation', description: 'Holdings around a central readout' },
  { id: 'heatmap', label: 'Square grid', description: 'Tiles sized by dollar value' },
] as const;

export type ChartView = (typeof views)[number]['id'];
export const readView = (id: unknown): ChartView => views.find(v => v.id === id)?.id ?? 'device';

export interface Slice {
  id: string;
  label: string;
  color: string;
  icon?: string;
  value: number;
  share: number;
  offset: number;
  parts: { label: string; value: number }[];
}

export interface ChartProps {
  slices: Slice[];
  active: Slice;
  onSelect: (item: Slice) => void;
}

export function allocationSlices(balances: BalanceRow[]): Slice[] {
  // Use the same asset and network grouping for all four charts. Bound the
  // number of visual targets without losing the tail's value or breakdown.
  const assets = groupAllocationByAsset(balances, colorForSymbol);
  const total = assets.reduce((sum, a) => sum + a.value, 0);
  if (!total || !Number.isFinite(total)) return [];
  const icons = new Map<string, string>();
  for (const b of balances) {
    // Only reuse first-party artwork. A token cannot add a new remote
    // request to the dashboard by supplying an arbitrary icon URL.
    if (b.icon?.startsWith('https://api.keepkey.info/coins/')) icons.set(assetTicker(b), b.icon);
  }
  const items = assets.slice(0, assets.length > 8 ? 7 : 8).map(a => ({
    ...a,
    id: 'asset:' + a.id,
    icon: icons.get(a.id),
    color: /^#[a-f0-9]{6}$/i.test(a.color) ? a.color : colorForSymbol(a.label),
    parts: a.parts.map(p => ({ label: getChainDisplayName(p.networkId), value: p.value })),
  }));
  if (assets.length > 8) {
    const tail = assets.slice(7);
    items.push({
      id: 'other',
      label: 'Other',
      icon: undefined,
      color: '#858594',
      value: tail.reduce((sum, item) => sum + item.value, 0),
      parts: tail.map(a => ({ label: a.label, value: a.value })),
    });
  }
  let offset = 0;
  return items.map(item => {
    const share = item.value / total;
    const slice = { ...item, offset, share };
    offset += share;
    return slice;
  });
}

export const percentage = (share: number) => (share > 0 && share < 0.001 ? '<0.1%' : `${(share * 100).toFixed(1)}%`);

// Split each rectangle near half the remaining value on its longer axis.
// Every leaf has its true USD area, including a single asset at 100%.
export function gridTiles(
  slices: Slice[],
  x = 0,
  y = 0,
  width = 320,
  height = 132,
): {
  item: Slice;
  x: number;
  y: number;
  width: number;
  height: number;
}[] {
  if (!slices.length) return [];
  if (slices.length === 1) return [{ item: slices[0], x, y, width, height }];
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  let i = 1;
  let left = slices[0].value;
  while (i < slices.length - 1 && Math.abs(left + slices[i].value - total / 2) < Math.abs(left - total / 2)) {
    left += slices[i++].value;
  }
  const a = slices.slice(0, i);
  const b = slices.slice(i);
  if (width >= height) {
    const cut = width * (left / total);
    return [...gridTiles(a, x, y, cut, height), ...gridTiles(b, x + cut, y, width - cut, height)];
  }
  const cut = height * (left / total);
  return [...gridTiles(a, x, y, width, cut), ...gridTiles(b, x, y + cut, width, height - cut)];
}
