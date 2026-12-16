import React, { useEffect, useState } from 'react';
import { Box, Button, Flex, Spinner, Text } from '@chakra-ui/react';
import { CheckCircleIcon, WarningIcon } from '@chakra-ui/icons';
import { FiMonitor } from 'react-icons/fi';
import { tokens } from '../styles/tokens';
import BottomSheet from './v2/BottomSheet';
import {
  addressForRow,
  deriveReceiveAddress,
  showAddressOnDevice,
  supportsAddressDisplay,
  type AddressResult,
  type AddressRow,
} from './addressDisplay';

interface Props {
  networkId: string;
  row: AddressRow;
  address: string;
  label?: string;
  devicePresent: boolean;
}

// The comparison state belongs to one displayed address. An old device
// response cannot mark a newly selected account as matching.
export function ShowAddress({ networkId, row, address, label, devicePresent }: Props) {
  if (!address || !supportsAddressDisplay(networkId, address)) return null;
  if (!devicePresent) {
    return (
      <Button type="button" size="sm" variant="outline" w="full" isDisabled leftIcon={<FiMonitor />}>
        Connect KeepKey to verify
      </Button>
    );
  }
  const key = JSON.stringify([networkId, row.note, row.accountIndex, address]);
  return <AddressButton key={key} networkId={networkId} row={row} address={address} label={label} />;
}

function AddressButton({ networkId, row, address, label = 'Show on KeepKey' }: Omit<Props, 'devicePresent'>) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<AddressResult | null>(null);
  const show = async () => {
    setOpen(true);
    if (checking) return;
    setResult(null);
    setChecking(true);
    setResult(await showAddressOnDevice(networkId, row, address));
    setChecking(false);
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        w="full"
        minW={0}
        color={tokens.accentHi}
        borderColor={tokens.accentEdge}
        bg={tokens.accentDim}
        _hover={{ bg: tokens.surfaceHi }}
        leftIcon={<FiMonitor />}
        onClick={show}>
        {checking ? 'Check address on KeepKey' : label}
      </Button>
      <BottomSheet isOpen={open} title="Compare address" onClose={() => setOpen(false)}>
        <Box px={2} pb={2}>
          <Text className="mono" fontSize="sm" color="kk.text" wordBreak="break-all" userSelect="all" dir="ltr" mb={3}>
            {address}
          </Text>
          <Flex
            role="status"
            align="center"
            gap={2}
            color={!result ? 'kk.accent' : result.success ? 'kk.good' : 'kk.warn'}>
            {!result ? <Spinner size="sm" /> : result.success ? <CheckCircleIcon /> : <WarningIcon />}
            <Text fontWeight="semibold" fontSize="sm">
              {!result
                ? 'Check your KeepKey screen'
                : result.success
                  ? 'KeepKey returned this address'
                  : result.mismatch
                    ? 'Address mismatch'
                    : 'Address check incomplete'}
            </Text>
          </Flex>
          <Text fontSize="sm" color="kk.dim" mt={2}>
            {result && !result.success
              ? result.error
              : 'Compare every character with the address on your device. Only use it if they match.'}
          </Text>
        </Box>
      </BottomSheet>
    </>
  );
}

// The header has no receive-address cache. Resolve only its selected UTXO
// path locally and ignore responses from prior selections.
export function HeaderAddressCheck({ networkId, row, devicePresent }: Omit<Props, 'address'>) {
  const [derived, setDerived] = useState<{ networkId: string; row: AddressRow; address: string }>();
  useEffect(() => {
    if (!networkId.startsWith('bip122:')) return;
    let current = true;
    void deriveReceiveAddress(networkId, row).then(address => {
      if (current) setDerived({ networkId, row, address });
    });
    return () => {
      current = false;
    };
  }, [networkId, row]);
  const address = addressForRow(
    networkId,
    row,
    derived?.networkId === networkId && derived.row === row ? derived.address : '',
  );
  return <ShowAddress networkId={networkId} row={row} address={address} devicePresent={devicePresent} />;
}
