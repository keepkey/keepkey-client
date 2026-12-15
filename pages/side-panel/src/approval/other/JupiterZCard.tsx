import React, { useEffect, useState } from 'react';
import { Box, Flex, Text } from '@chakra-ui/react';
import { tokens, fonts } from '../../styles/tokens';
import { orderSetup, type JupiterZOrder } from '../../../../../chrome-extension/src/background/chains/solana-jupiterz';

export function useOrderSeconds(order?: JupiterZOrder) {
  const expiresAt = order?.expiresAt;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => {
      redraw(tick => tick + 1);
      if (Date.now() >= expiresAt) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0;
}

export function JupiterZCard({
  order,
  seconds,
  sending = false,
  device = false,
}: {
  order: JupiterZOrder;
  seconds: number;
  sending?: boolean;
  device?: boolean;
}) {
  const deadline = new Date(order.expiresAt).toISOString().slice(0, 19).replace('T', ' ');
  const time = seconds > 3600 ? 'Over 1h' : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  return (
    <Box
      w="full"
      bg={tokens.surfaceHi}
      p="3"
      borderRadius="lg"
      borderWidth="1px"
      borderColor={tokens.lineHi}
      color={tokens.text}
      fontSize="xs"
      data-jupiterz-review>
      <Flex align="center" justify="space-between" mb="2">
        <Text color={tokens.accentHi} fontWeight={600}>
          JupiterZ (5 bps) · {device ? 'Check on KeepKey' : sending ? 'Sign and send' : 'Sign only'}
        </Text>
        <Text
          flexShrink={0}
          ml="1"
          role="timer"
          fontFamily={fonts.mono}
          color={seconds <= 10 ? tokens.bad : tokens.text}
          fontWeight={600}>
          {seconds ? time + ' left' : 'Expired'}
        </Text>
      </Flex>
      <Flex align="center" gap="2" wrap="wrap" justify="space-between" mb="2">
        {['Pay', 'Receive'].map((label, i) => (
          <Box key={label}>
            <Text color={tokens.dim}>{label}</Text>
            <Text fontFamily={fonts.mono} fontSize="md" fontWeight={600} overflowWrap="anywhere">
              {i ? order.receive : order.pay}
            </Text>
          </Box>
        ))}
      </Flex>
      <Text>{orderSetup(order)}</Text>
      <Text mt="1" color={tokens.dim}>
        Maker pays {BigInt(order.feeLamports).toLocaleString('en-US')} lamports including{' '}
        {BigInt(order.priorityLamports).toLocaleString('en-US')} priority.
      </Text>
      <Box borderTopWidth="1px" borderColor={tokens.line3} pt="2" mt="2">
        <Text color={tokens.dim}>Maker · {order.makerSigned ? 'signature checked' : 'signature pending'}</Text>
        <Text fontFamily={fonts.mono} wordBreak="break-all">
          {order.maker}
        </Text>
        <Text mt="1">Expires {deadline} UTC</Text>
      </Box>
      <Text mt="2" color={tokens.warn}>
        {!seconds
          ? 'Expired. Reject this request and get a fresh quote.'
          : device
            ? 'If KeepKey shows the swap, check the amounts and costs, then tap and release. Check the maker and expiry before holding once. Decline if any terms are missing.'
            : sending
              ? 'Verify all terms on KeepKey. The extension submits after signing.'
              : 'Verify all terms on KeepKey. The site handles execution.'}
      </Text>
    </Box>
  );
}
