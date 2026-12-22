import React, { useEffect, useMemo, useState } from 'react';
import { Box, Flex, Spinner, Text } from '@chakra-ui/react';
import { ChevronDownIcon } from '@chakra-ui/icons';
import { tokens } from '../../styles/tokens';
import type { BalanceRow } from '../portfolio';
import { AssetIcon } from '../AssetIcon';
import { KeepKeyDevice } from '../KeepKeyDevice';
import DonutChart from '../DonutChart';
import AllocationBar from './AllocationBar';
import PortfolioViewPicker, { ViewPreview } from './PortfolioViewPicker';
import RollingBalance, { formatUsd } from './RollingBalance';
import {
  allocationSlices,
  gridTiles,
  percentage,
  readView,
  VIEW_KEY,
  type ChartProps,
  type ChartView,
  type Slice,
} from './allocation';

function Constellation({ slices, active, onSelect }: ChartProps) {
  return (
    <Box position="relative" w="full" maxW="390px" mx="auto" aspectRatio={2} minH="144px">
      <svg
        viewBox="0 0 320 160"
        width="100%"
        height="100%"
        preserveAspectRatio="none"
        fill="none"
        aria-hidden="true"
        style={{ position: 'absolute' }}>
        <ellipse cx="160" cy="80" rx="130" ry="57" stroke={tokens.line3} strokeDasharray="2 4" />
        <ellipse cx="160" cy="80" rx="103" ry="43" stroke={tokens.line} />
        <ellipse cx="160" cy="80" rx="147" ry="69" stroke={tokens.surfaceHi} />
      </svg>
      <Flex position="absolute" inset="0" direction="column" align="center" justify="center" pointerEvents="none">
        <Text maxW="38%" isTruncated fontSize="16px" fontWeight={600}>
          {active.label}
        </Text>
        <Text className="mono" fontSize="13px" color="kk.dim">
          {percentage(active.share)}
        </Text>
      </Flex>
      {slices.map((s, i) => {
        const angle = (2 * Math.PI * i) / slices.length - Math.PI / 2;
        const selected = active.id === s.id;
        const size = Math.round(21 + 13 * Math.sqrt(s.share));
        return (
          <Flex
            key={s.id}
            as="button"
            type="button"
            aria-label={`${s.label} ${percentage(s.share)}`}
            aria-pressed={selected}
            title={`${s.label} · ${formatUsd(s.value)}`}
            onClick={() => onSelect(s)}
            position="absolute"
            left={`${50 + 40.625 * Math.cos(angle)}%`}
            top={`${50 + 35.625 * Math.sin(angle)}%`}
            transform="translate(-50%,-50%)"
            p="4px"
            justify="center"
            align="center"
            borderRadius="full"
            bg="kk.bg"
            boxShadow={selected ? `0 0 0 1px ${s.color}, 0 0 20px ${s.color}66` : `0 0 0 1px ${tokens.lineHi}`}
            _hover={{ bg: 'kk.lineHi' }}
            transition="box-shadow 180ms ease">
            <AssetIcon src={s.icon} symbol={s.label} size={size} />
          </Flex>
        );
      })}
    </Box>
  );
}

function SquareGrid({ slices, active, onSelect }: ChartProps) {
  return (
    <Box position="relative" w="full" height="clamp(118px, 40vw, 160px)" borderRadius="10px" overflow="hidden">
      {gridTiles(slices).map(({ item, x, y, width, height }) => (
        <Flex
          as="button"
          type="button"
          key={item.id}
          aria-label={`${item.label} ${percentage(item.share)}`}
          title={`${item.label} · ${formatUsd(item.value)}`}
          aria-pressed={active.id === item.id}
          onClick={() => onSelect(item)}
          position="absolute"
          direction="column"
          justify="center"
          align="center"
          left={`${(100 * x) / 320}%`}
          top={`${(100 * y) / 132}%`}
          width={`${(100 * width) / 320}%`}
          height={`${(100 * height) / 132}%`}
          overflow="hidden"
          border="1px solid"
          borderColor="kk.bg"
          borderRadius="7px"
          bg={tokens.bg}
          backgroundImage={`linear-gradient(140deg,${item.color}82,${item.color}24)`}
          boxShadow={active.id === item.id ? `inset 0 0 0 1px ${item.color}` : 'none'}
          _hover={{ filter: 'brightness(1.25)' }}>
          {width >= 44 && height >= 24 && (
            <Text fontWeight={600} fontSize="13px" maxW="90%" isTruncated>
              {item.label}
            </Text>
          )}
          {width >= 64 && height >= 48 && (
            <Text className="mono" fontSize="11px">
              {percentage(item.share)}
            </Text>
          )}
        </Flex>
      ))}
    </Box>
  );
}

function Allocation({ slices, mode }: { slices: Slice[]; mode: ChartView }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const chosen = slices.find(s => s.id === selected);
  const active = chosen ?? slices[0];
  const onSelect = (s: Slice) => setSelected(id => (id === s.id ? null : s.id));
  const props = { slices, active, onSelect };
  const ring = mode === 'donut';
  const visibleCount = ring ? 4 : 3;
  const legend = expanded ? slices : slices.slice(0, visibleCount);
  return (
    <Box mt={3} animation="kk-rise 300ms ease both">
      <Flex direction={ring ? 'row' : 'column'} align={ring ? 'center' : 'stretch'} gap={ring ? 5 : 2}>
        {mode === 'stack' ? (
          <AllocationBar {...props} />
        ) : ring ? (
          <DonutChart {...props} />
        ) : mode === 'orbital' ? (
          <Constellation {...props} />
        ) : (
          <SquareGrid {...props} />
        )}
        <Flex
          flex={1}
          minW={0}
          gap={ring ? 0 : 3}
          wrap="wrap"
          direction={ring ? 'column' : 'row'}
          fontSize="11px"
          className="mono">
          {legend.map(s => (
            <Flex
              key={s.id}
              as="button"
              type="button"
              align="center"
              minH="25px"
              gap="6px"
              maxW="100%"
              color={s === chosen ? tokens.accentHi : tokens.dim}
              data-allocation-asset={s.id}
              onClick={() => onSelect(s)}
              aria-expanded={s === chosen}
              title={`${s.label} · ${formatUsd(s.value)}`}
              _hover={{ color: 'kk.text' }}>
              <Box boxSize="7px" borderRadius="full" bg={s.color} flexShrink={0} />
              <Text isTruncated maxW={ring ? '80px' : '62px'}>
                {s.label}
              </Text>
              <Text ml={ring ? 'auto' : 0}>{percentage(s.share)}</Text>
              {s.parts.length > 1 && <ChevronDownIcon transform={s === chosen ? 'rotate(180deg)' : undefined} />}
            </Flex>
          ))}
          {slices.length > visibleCount && (
            <Box
              as="button"
              type="button"
              minH="25px"
              textAlign="left"
              color="kk.dim"
              aria-expanded={expanded}
              onClick={() => setExpanded(v => !v)}>
              {expanded ? 'Show less' : `+${slices.length - visibleCount} more`}
            </Box>
          )}
        </Flex>
      </Flex>
      {chosen && (
        <Box mt={1} px={3} py={2} borderRadius="10px" bg="kk.surface" fontSize="12px" data-allocation-split={chosen.id}>
          <Flex justify="space-between" align="center" gap={2}>
            <Text isTruncated fontWeight={600}>
              {chosen.label} · {percentage(chosen.share)}
            </Text>
            <Text className="mono">{formatUsd(chosen.value)}</Text>
          </Flex>
          <Box maxH="112px" overflowY="auto">
            {chosen.parts.map((p, i) => (
              <Flex key={i} justify="space-between" gap={2} mt={1} color="kk.dim">
                <Text isTruncated>{p.label}</Text>
                <Text className="mono" whiteSpace="nowrap">
                  {percentage(p.value / chosen.value)} · {formatUsd(p.value)}
                </Text>
              </Flex>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

interface PortfolioChartProps {
  balances: BalanceRow[];
  total: number | null;
  loading: boolean;
  networkId?: string;
  followCursor?: boolean;
  view: ReturnType<typeof usePortfolioView>;
}

export function usePortfolioView() {
  const [mode, setMode] = useState<ChartView>('device');
  const [unsaved, setUnsaved] = useState(false);
  const choice = React.useRef(0);
  useEffect(() => {
    let current = true;
    void chrome.storage.local
      .get(VIEW_KEY)
      .then(data => {
        if (current && choice.current === 0) setMode(readView(data[VIEW_KEY]));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  const choose = (view: ChartView) => {
    const id = ++choice.current;
    setMode(view);
    setUnsaved(false);
    void chrome.storage.local.set({ [VIEW_KEY]: view }).catch(() => {
      if (id === choice.current) setUnsaved(true);
    });
  };

  return { mode, unsaved, choose };
}

export default function PortfolioChart({
  balances,
  total,
  loading,
  networkId,
  followCursor,
  view,
}: PortfolioChartProps) {
  const { mode, unsaved, choose } = view;
  const slices = useMemo(() => allocationSlices(balances), [balances]);
  return (
    <>
      <Flex justify="space-between" align="center" pt={1} gap={1}>
        <Text className="kk-eyebrow">Total balance</Text>
        <PortfolioViewPicker mode={mode} onChange={choose} />
      </Flex>
      {unsaved && (
        <Text role="status" color="kk.warn" fontSize="xs">
          Couldn’t save this view for next time.
        </Text>
      )}
      {loading || total === null ? (
        <Flex align="center" height="48px" mt="6px" gap={3} color="kk.dim" role="status">
          {loading ? (
            <>
              <Spinner size="sm" color="kk.accent" />
              <Text fontSize="sm">Fetching balances</Text>
            </>
          ) : (
            <Text className="kk-numeral" fontSize="40px" aria-label="Balance unavailable">
              —
            </Text>
          )}
        </Flex>
      ) : (
        <RollingBalance value={total} size={Math.min(40, Math.floor(440 / formatUsd(total).length))} />
      )}
      {mode === 'device' ? (
        <KeepKeyDevice hero networkId={networkId} followCursor={followCursor} />
      ) : (
        !loading &&
        (slices.length > 0 ? (
          <Allocation key={mode} mode={mode} slices={slices} />
        ) : (
          <Flex color="kk.dim" align="center" gap={2} fontSize="xs" mt={2} minH="30px">
            <Box color={tokens.faint} flexShrink={0}>
              <ViewPreview mode={mode} size={26} />
            </Box>
            <Text>
              {total === 0 ? 'Receive funds to see your allocation.' : 'Allocation needs balances with prices.'}
            </Text>
          </Flex>
        ))
      )}
    </>
  );
}
