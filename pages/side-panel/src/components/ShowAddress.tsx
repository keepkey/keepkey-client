import React, { useRef, useState } from 'react';
import { Box, Button, Flex, Spinner, Text } from '@chakra-ui/react';
import { CheckCircleIcon, WarningIcon } from '@chakra-ui/icons';
import { tokens } from '../styles/tokens';
import BottomSheet from './v2/BottomSheet';
import { KeepKeyDevice } from './KeepKeyDevice';
import { getChainDisplayName } from './chainDisplay';
import { showAddressOnDevice, supportsAddressDisplay, type AddressResult, type AddressRow } from './addressDisplay';

interface Props {
  networkId: string;
  row: AddressRow;
  address: string;
  devicePresent: boolean;
  accountLabel?: string;
  onMismatch?: (address: string) => void;
}

// The comparison state belongs to one displayed address. An old device
// response cannot mark a newly selected account as matching.
export function ShowAddress({ networkId, row, address, devicePresent, ...props }: Props) {
  if (!address || !supportsAddressDisplay(networkId, address)) return null;
  if (!devicePresent) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        w="full"
        height="44px"
        isDisabled
        leftIcon={<KeepKeyDevice networkId={networkId} />}>
        Connect KeepKey to verify
      </Button>
    );
  }
  const key = JSON.stringify([networkId, row.note, row.accountIndex, address]);
  return <AddressButton key={key} networkId={networkId} row={row} address={address} {...props} />;
}

function AddressButton({ networkId, row, address, accountLabel, onMismatch }: Omit<Props, 'devicePresent'>) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<AddressResult | null>(null);
  const pending = useRef(false);
  const mismatch = result && !result.success && result.mismatch;
  const show = async () => {
    setOpen(true);
    // Closing the preview cannot cancel a request on the physical device.
    if (pending.current || mismatch) return;
    pending.current = true;
    setResult(null);
    setChecking(true);
    const reply = await showAddressOnDevice(networkId, row, address);
    pending.current = false;
    setResult(reply);
    setChecking(false);
    if (!reply.success && reply.mismatch) onMismatch?.(address);
  };
  const close = () => setOpen(false);
  const retry = result && !result.success && !mismatch;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        w="full"
        height="44px"
        minW={0}
        color={mismatch ? 'kk.bad' : tokens.accentHi}
        borderColor={mismatch ? 'kk.bad' : tokens.accentEdge}
        bg={tokens.accentDim}
        _hover={{ bg: tokens.surfaceHi }}
        leftIcon={<KeepKeyDevice networkId={networkId} />}
        aria-haspopup="dialog"
        onClick={show}>
        {checking ? 'Check on KeepKey' : mismatch ? 'Address mismatch' : 'Show on KeepKey'}
      </Button>
      <BottomSheet isOpen={open} title="Compare address" onClose={close}>
        <Box px={2} pb={2}>
          <Flex align="baseline" justify="space-between" gap={2} mt={1} flexWrap="wrap">
            <Text className="kk-eyebrow">Device preview</Text>
            <Text color="kk.dim" fontSize="xs" overflowWrap="anywhere">
              {[getChainDisplayName(networkId), accountLabel].filter(Boolean).join(' · ')}
            </Text>
          </Flex>
          <KeepKeyDevice address={address} mismatch={!!mismatch} />
          {address.length > 104 && (
            <Text
              className="mono"
              fontSize="sm"
              color="kk.text"
              wordBreak="break-all"
              userSelect="all"
              dir="ltr"
              mb={3}>
              {address}
            </Text>
          )}
          <Box role="status" aria-live="polite" aria-atomic="true" borderTop="1px solid" borderColor="kk.lineHi" pt={4}>
            <Flex
              align="center"
              gap={2}
              color={!result ? tokens.accentHi : result.success ? 'kk.good' : mismatch ? 'kk.bad' : 'kk.warn'}>
              {!result ? <Spinner size="sm" /> : result.success ? <CheckCircleIcon /> : <WarningIcon />}
              <Text fontWeight="semibold" fontSize="15px">
                {!result
                  ? 'Check your KeepKey screen'
                  : result.success
                    ? 'KeepKey returned the same address'
                    : mismatch
                      ? 'Address mismatch'
                      : 'Address check incomplete'}
              </Text>
            </Flex>
            <Text fontSize="sm" color="kk.dim" mt={1.5}>
              {!result
                ? 'Compare every character with your physical KeepKey. Confirm on the device only if they match.'
                : result.success
                  ? 'Only use this address if it matches what you saw on your physical KeepKey.'
                  : mismatch
                    ? 'Do not use this address. Reconnect your KeepKey and reopen Receive.'
                    : result.error}
            </Text>
          </Box>
          {result && (
            <Button
              type="button"
              variant="keycapSecondary"
              width="full"
              height="42px"
              mt={4}
              mb={2}
              onClick={retry ? show : close}>
              {retry ? 'Try again' : result.success ? 'Done' : 'Close'}
            </Button>
          )}
        </Box>
      </BottomSheet>
    </>
  );
}
