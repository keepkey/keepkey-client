import React from 'react';
import { Box, Button, Flex, Menu, MenuButton, MenuItem, MenuList, Portal, Text } from '@chakra-ui/react';
import { CheckIcon, ChevronDownIcon } from '@chakra-ui/icons';
import { tokens } from '../../styles/tokens';
import { views, type ChartView } from './allocation';

// Like Vault's picker, the trigger shows the current view, and every
// choice carries a recognizable miniature of the chart it will open.
export function ViewPreview({ mode, size = 30 }: { mode: ChartView; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="currentColor" aria-hidden="true">
      {mode === 'device' && (
        <g transform="rotate(-9 14 14)">
          <rect x="2" y="8" width="24" height="12" rx="1.6" stroke="currentColor" strokeWidth="1.6" fill="none" />
          <path d="M2 8 4 5.8H25L26 8Z" opacity=".65" />
          <path d="M12 10v8m4-6-4 3m1-1 4 4" stroke="currentColor" strokeWidth="1.5" fill="none" />
        </g>
      )}
      {mode === 'stack' && (
        <>
          <rect x="2" y="9" width="11" height="9" rx="1.3" />
          <rect x="14" y="9" width="7" height="9" rx="1.3" opacity=".7" />
          <rect x="22" y="9" width="4" height="9" rx="1.3" opacity=".45" />
          <path d="M2 20h6v1.5H2zm9 0h6v1.5h-6zm9 0h6v1.5h-6z" opacity=".6" />
        </>
      )}
      {mode === 'donut' && (
        <g stroke="currentColor" strokeWidth="4" fill="none">
          <circle cx="14" cy="14" r="10" opacity=".35" />
          <path d="M14 4a10 10 0 0 1 9 14.36" />
          <path d="M21.6 20.5A10 10 0 0 1 6 20" opacity=".75" />
        </g>
      )}
      {mode === 'orbital' && (
        <>
          <circle cx="14" cy="14" r="10" stroke="currentColor" strokeDasharray="2 2" fill="none" opacity=".6" />
          <circle cx="14" cy="14" r="3" />
          <circle cx="4" cy="14" r="2.3" />
          <circle cx="24" cy="14" r="2" />
          <circle cx="14" cy="4" r="2.2" />
          <circle cx="14" cy="24" r="1.8" />
        </>
      )}
      {mode === 'heatmap' && (
        <>
          <rect x="3" y="3" width="12" height="14" rx="1.5" />
          <rect x="3" y="19" width="12" height="6" rx="1.5" opacity=".45" />
          <rect x="17" y="3" width="8" height="10" rx="1.5" opacity=".7" />
          <rect x="17" y="15" width="8" height="10" rx="1.5" opacity=".55" />
        </>
      )}
    </svg>
  );
}

export default function PortfolioViewPicker({
  mode,
  onChange,
}: {
  mode: ChartView;
  onChange: (mode: ChartView) => void;
}) {
  const current = views.find(v => v.id === mode)!;
  return (
    <Menu placement="bottom-end" isLazy>
      <MenuButton
        as={Button}
        variant="ghost"
        size="sm"
        px={2.5}
        color="kk.dim"
        bg="kk.surface"
        border="1px solid"
        borderColor="kk.lineHi"
        borderRadius="full"
        aria-label={`Switch portfolio view, ${current.label}`}
        title="Switch portfolio view">
        <Flex align="center" gap={1.5}>
          <Box color={tokens.accentHi}>
            <ViewPreview mode={mode} size={19} />
          </Box>
          <Text fontSize="12px">{current.label}</Text>
          <ChevronDownIcon boxSize={4} />
        </Flex>
      </MenuButton>
      <Portal>
        <MenuList
          aria-label="Portfolio view"
          minW={0}
          w="min(284px, calc(100vw - 28px))"
          p="5px"
          bg="kk.surface"
          borderColor="kk.lineHi"
          borderRadius="14px"
          boxShadow="0 16px 54px #000b">
          {views.map(view => {
            const selected = mode === view.id;
            return (
              <MenuItem
                key={view.id}
                onClick={() => onChange(view.id)}
                bg={selected ? 'kk.surface3' : 'transparent'}
                _focus={{ bg: 'kk.lineHi' }}
                borderRadius="10px"
                px={2}
                py={2}
                gap={3}
                aria-current={selected}>
                <Flex
                  boxSize="40px"
                  align="center"
                  justify="center"
                  flexShrink={0}
                  borderRadius="9px"
                  bg="kk.bg"
                  color={selected ? tokens.accentHi : tokens.dim}>
                  <ViewPreview mode={view.id} />
                </Flex>
                <Box>
                  <Flex align="center" gap={2}>
                    <Text fontSize="14px" fontWeight={600}>
                      {view.label}
                    </Text>
                    {selected && <CheckIcon color={tokens.accentHi} boxSize="11px" />}
                  </Flex>
                  <Text color="kk.dim" fontSize="11px">
                    {view.description}
                  </Text>
                </Box>
              </MenuItem>
            );
          })}
        </MenuList>
      </Portal>
    </Menu>
  );
}
