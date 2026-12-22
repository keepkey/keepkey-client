import React from 'react';
import { Box, Flex, Text } from '@chakra-ui/react';
import { percentage, type ChartProps } from './v2/allocation';

export default function DonutChart({ slices, active, onSelect }: ChartProps) {
  return (
    <Box position="relative" w="126px" h="126px" flexShrink={0}>
      <svg width="100%" height="100%" viewBox="0 0 120 120" fill="none" aria-hidden="true">
        {slices.map(s => {
          const arc = 100 * s.share;
          const gap = slices.length > 1 ? Math.min(0.65, arc * 0.15) : 0;
          return (
            <circle
              key={s.id}
              cx="60"
              cy="60"
              r="49"
              pathLength={100}
              transform="rotate(-90 60 60)"
              stroke={s.color}
              strokeWidth={active.id === s.id ? 18 : 13}
              strokeDasharray={`${arc - gap} ${100 - arc + gap}`}
              strokeDashoffset={-100 * s.offset}
              style={{ cursor: 'pointer', transition: 'stroke-width 150ms ease' }}
              onClick={() => onSelect(s)}>
              <title>{`${s.label} · ${percentage(s.share)}`}</title>
            </circle>
          );
        })}
      </svg>
      <Flex position="absolute" inset="0" direction="column" align="center" justify="center" pointerEvents="none">
        <Text fontWeight={600} fontSize="14px" maxW="74px" isTruncated>
          {active.label}
        </Text>
        <Text className="mono" color="kk.dim" fontSize="12px">
          {percentage(active.share)}
        </Text>
      </Flex>
    </Box>
  );
}
