import { Box, Text } from '@chakra-ui/react';
import { tokens } from '../styles/tokens';

export const isSolanaTwoStepTransfer = (event: { type?: string; unsignedTx?: { solanaTwoStep?: boolean } }) =>
  event?.type === 'transfer' && event.unsignedTx?.solanaTwoStep === true;

export function SolanaTransferSteps() {
  return (
    <Box borderWidth="1px" borderColor={tokens.accentEdge} bg={tokens.accentDim} borderRadius="md" p={3} fontSize="sm">
      <Text fontWeight={600} color={tokens.accentHi} mb={1}>
        Sign in two steps
      </Text>
      <Text>1. Review the amount, fee and recipient on your KeepKey. This step does not sign.</Text>
      <Text mt={2}>
        2. Desktop refreshes the Solana blockhash. The amount, fee and recipient stay the same. Hold the button on your
        KeepKey to sign only if everything matches.
      </Text>
    </Box>
  );
}
