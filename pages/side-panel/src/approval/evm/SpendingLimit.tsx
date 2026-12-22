import { Box, Button, Flex, Input, Text } from '@chakra-ui/react';
import React from 'react';
import { allowanceUnits, type AllowanceChoice, type AllowanceReview } from '@extension/shared';
import { fonts, tokens } from '../../styles/tokens';
import { KvRow, Surface } from '../ui';

type Props = {
  review: AllowanceReview;
  choice: AllowanceChoice;
  onChange: (choice: AllowanceChoice) => void;
  busy: boolean;
};

export function SpendingLimit({ review, choice, onChange, busy }: Props) {
  const choosing = review.stage === 'choose';
  const limited = choice.source === 'limit';
  const unavailable = review.decimals === null;
  const selected = limited && unavailable ? null : choice.source;
  const incompatible = review.incompatibleFirmware;
  const invalid = limited && choice.amount !== '' && allowanceUnits(choice.amount, review.decimals) === null;
  const unit = review.symbol || 'tokens';
  return (
    <Surface edge={choosing || review.amount === 'Unlimited' ? 'warn' : 'neutral'}>
      <Text as="h2" fontSize="15px" fontWeight={600} color={tokens.text}>
        {choosing ? 'Spending limit' : 'Review spending limit'}
      </Text>
      {choosing ? (
        <>
          <Text fontSize="12.5px" color={tokens.dim} mt="5px">
            The app requested unlimited access to your {unit}. Changing gas fees leaves that permission unchanged.
          </Text>
          {incompatible && (
            <Text role="alert" fontSize="12.5px" color={tokens.warn} mt="8px">
              Firmware {incompatible} can’t display an unlimited {unit} approval. A firmware update with support for
              unlimited approvals is required. {unavailable ? 'Reject this request.' : 'You can set a limit instead.'}
            </Text>
          )}
          <Flex gap="6px" mt="12px" role="group" aria-label="Spending limit">
            {(['limit', 'original'] as const).map(source => (
              <Button
                key={source}
                size="sm"
                flex="1"
                variant="outline"
                fontSize="12px"
                isDisabled={busy || (source === 'limit' ? unavailable : !!incompatible)}
                aria-pressed={selected === source}
                borderColor={selected === source ? tokens.accent : tokens.line3}
                color={selected === source ? tokens.text : tokens.dim}
                bg={selected === source ? tokens.surface3 : tokens.surface}
                onClick={() =>
                  source !== choice.source && onChange(source === 'limit' ? { source, amount: '' } : { source })
                }>
                {source === 'limit' ? 'Set a limit' : 'Unlimited'}
              </Button>
            ))}
          </Flex>
          {limited && unavailable ? (
            <Text fontSize="12px" color={tokens.warn} mt="10px">
              Token decimals couldn’t be verified. A custom limit is unavailable.
            </Text>
          ) : limited ? (
            <Box mt="12px">
              <Text as="label" htmlFor="allowance-limit" fontSize="12px" color={tokens.dim}>
                Maximum amount in {unit}
              </Text>
              <Input
                id="allowance-limit"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                fontFamily={fonts.mono}
                mt="5px"
                maxLength={80}
                value={choice.amount}
                isInvalid={invalid}
                isDisabled={busy}
                onChange={e => onChange({ source: 'limit', amount: e.target.value })}
              />
              <Text fontSize="12px" color={invalid ? tokens.warn : tokens.dim} mt="5px" aria-live="polite">
                {invalid
                  ? review.decimals
                    ? 'Enter a positive amount with up to ' + review.decimals + ' decimal places.'
                    : 'Enter a positive whole number.'
                  : 'You’ll review the updated approval before signing.'}
              </Text>
            </Box>
          ) : (
            <Text fontSize="12px" color={tokens.warn} mt="10px">
              The spender can use all current and future {unit} until you revoke access.
            </Text>
          )}
        </>
      ) : (
        <>
          <Text fontSize="20px" color={tokens.text} fontFamily={fonts.mono} wordBreak="break-all" mt="8px">
            {review.amount} {unit}
          </Text>
          <Text fontSize="12px" color={tokens.dim}>
            {review.amount === 'Unlimited'
              ? 'The spender can use all current and future tokens until you revoke access.'
              : 'This replaces the unlimited request.'}
          </Text>
          {review.amount !== 'Unlimited' && <KvRow label="Base units">{review.baseUnits}</KvRow>}
        </>
      )}
      <KvRow label="Spender">{review.spender}</KvRow>
      <KvRow label="Token" last>
        {review.token}
      </KvRow>
    </Surface>
  );
}
