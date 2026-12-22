import React from 'react';
import { Box, Flex } from '@chakra-ui/react';
import { percentage, type ChartProps } from './allocation';

export default function AllocationBar({ slices, active, onSelect }: ChartProps) {
  return (
    <Flex height="26px" borderRadius="7px" overflow="hidden" bg="kk.line">
      {slices.map(s => (
        <Box
          as="button"
          type="button"
          key={s.id}
          title={`${s.label} · ${percentage(s.share)}`}
          aria-label={`${s.label} ${percentage(s.share)}`}
          aria-pressed={s.id === active.id}
          flex={`0 0 ${s.share * 100}%`}
          minWidth={0}
          overflow="hidden"
          whiteSpace="nowrap"
          bg={s.color}
          backgroundImage="linear-gradient(180deg,#ffffff1f,#0002)"
          borderRight={s === slices.at(-1) ? 0 : '2px solid'}
          borderColor="kk.bg"
          fontSize="11px"
          fontWeight={700}
          color="white"
          textShadow="0 1px 4px #000c"
          _hover={{ filter: 'brightness(1.2)' }}
          _focusVisible={{ boxShadow: 'inset 0 0 0 2px white' }}
          onClick={() => onSelect(s)}>
          {s.share >= 0.18 && s.label.length <= 5 ? s.label : ''}
        </Box>
      ))}
    </Flex>
  );
}
