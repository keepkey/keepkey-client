import { Box, Flex, Text } from '@chakra-ui/react';
import { tokens, fonts } from '../../styles/tokens';

import type { SolanaTxSummary } from '../../../../../chrome-extension/src/background/chains/solanaTxSummary';
import type {
  jupiterPreview,
  VaultSolanaDecode,
} from '../../../../../chrome-extension/src/background/chains/solanaJupiterPreview';

type Preview = NonNullable<ReturnType<typeof jupiterPreview>>;

const sol = (lamports: string) => {
  const l = BigInt(lamports);
  const frac = (l % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return `${l / 1_000_000_000n}${frac ? '.' + frac : ''} SOL`;
};

const Row = ({ label, value }: { label: string; value: string }) => (
  <Flex justify="space-between" gap={3} py="3px">
    <Text fontSize="xs" color={tokens.dim} flexShrink={0}>
      {label}
    </Text>
    <Text fontSize="xs" fontFamily={fonts.mono} color={tokens.text} textAlign="right" wordBreak="break-all">
      {value}
    </Text>
  </Flex>
);

// Only supply display units for exact, known mint addresses. Keep the full
// mint visible, including when Vault resolved it through a lookup table.
const amount = (units: string, mint: string) => {
  if (mint === 'So11111111111111111111111111111111111111112') return sol(units).replace(' SOL', ' wSOL');
  if (mint === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') {
    const digits = units.padStart(7, '0');
    const fraction = digits.slice(-6).replace(/0+$/, '');
    return `${digits.slice(0, -6)}${fraction ? '.' + fraction : ''} USDC`;
  }
  return `${units} base units`;
};

function JupiterQuote({ preview: p, count }: { preview: Preview; count: number }) {
  return (
    <Box p={3} borderWidth="1px" borderColor={tokens.lineHi} borderRadius="md">
      <Text fontSize="sm" fontWeight={600} color={tokens.text}>
        Jupiter swap · instruction {p.instruction} of {count}
      </Text>
      <Text fontSize="xs" color={tokens.warn} mb={2}>
        {p.exactOut
          ? 'You may spend more than the quote. The maximum is unverified.'
          : 'You may receive less than the quote. The minimum is unverified.'}{' '}
        Other instructions can change your balance.
      </Text>
      <Row label={p.exactOut ? 'Quoted input' : 'Input'} value={amount(p.input, p.inputMint)} />
      <Row label={p.exactOut ? 'Output' : 'Quoted output'} value={amount(p.output, p.outputMint)} />
      <Row label="Slippage" value={`${p.slippageBps / 100}%`} />
      <Row label="Platform fee" value={`${p.platformFeeBps / 100}%`} />
      {p.positiveSlippageBps > 0 && <Row label="Positive slippage" value={`${p.positiveSlippageBps / 100}%`} />}
      <Row label="Input mint" value={p.inputMint} />
      <Row label="Output mint" value={p.outputMint} />
      <Row label="Output account" value={p.destination} />
      {p.lookupMints && (
        <Text fontSize="xs" color={tokens.warn}>
          Vault used address lookups to identify the mints.
        </Text>
      )}
    </Box>
  );
}

export default function SolanaTxDetails({
  summary,
  error,
  vault,
  preview,
}: {
  summary?: SolanaTxSummary;
  error?: string;
  vault?: VaultSolanaDecode;
  preview?: Preview;
}) {
  if (!summary) {
    return (
      <Box p={3} borderWidth="1px" borderColor={tokens.bad} borderRadius="md" mb={4}>
        <Text fontWeight={600} color={tokens.bad}>
          KeepKey could not read this transaction
        </Text>
        <Text fontSize="sm" color={tokens.text}>
          {error || 'No decoded summary is available.'} Reject this request.
        </Text>
      </Box>
    );
  }

  const decoded = vault?.solanaDecoded;
  const fee = decoded?.maxNetworkFeeLamports;
  const warnings: Array<{ severity: 'danger' | 'caution'; code: string; text: string }> = [...summary.warnings];
  if (vault?.solanaDecodeError) {
    warnings.push({
      severity: 'danger',
      code: 'VAULT_DECODE',
      text: 'Vault could not decode this transaction. Reject it if you cannot verify the effects.',
    });
  }
  if (decoded?.altResolutionIncomplete) {
    warnings.push({
      severity: 'caution',
      code: 'VAULT_LOOKUP',
      text: 'Vault could not resolve all address lookup tables. Some account identities are unknown.',
    });
  }
  if (vault?.requiresBlindSigningConsent) {
    warnings.push({
      severity: 'danger',
      code: 'BLIND_SIGNING',
      text: 'Vault flagged possible blind signing. Reject the request if you cannot verify what the device asks you to sign.',
    });
  }
  return (
    <Flex direction="column" gap={3} mb={4}>
      {preview && <JupiterQuote preview={preview} count={summary.instructions.length} />}
      {warnings.map((w, index) => (
        <Box
          key={w.code + index}
          p={3}
          borderWidth="1px"
          borderRadius="md"
          borderColor={w.severity === 'danger' ? tokens.bad : tokens.warn}>
          <Text fontSize="sm" color={w.severity === 'danger' ? tokens.bad : tokens.warn} fontWeight={600}>
            {w.severity === 'danger' ? 'High risk' : 'Check this'}
          </Text>
          <Text fontSize="sm" color={tokens.text} overflowWrap="anywhere">
            {w.text}
          </Text>
        </Box>
      ))}

      <Box>
        {BigInt(summary.solOutLamports) > 0n && (
          <>
            <Row label="Direct SOL debits" value={sol(summary.solOutLamports)} />
            <Text fontSize="xs" color={tokens.dim}>
              Includes transfers and account funding. {preview && 'This may fund the swap itself.'}
            </Text>
          </>
        )}
        {!decoded?.altResolutionIncomplete && typeof fee === 'string' && /^\d{1,20}$/.test(fee) ? (
          <Row label="Network fee (max)" value={sol(fee)} />
        ) : (
          summary.priorityFeeLamports && <Row label="Priority fee (max)" value={sol(summary.priorityFeeLamports)} />
        )}
        <Row label="Fee payer" value={summary.feePayer} />
      </Box>

      {summary.instructions.map((ix, n) => (
        <Box
          key={n}
          p={3}
          borderWidth="1px"
          borderRadius="md"
          borderColor={ix.known ? tokens.lineHi : tokens.bad}
          bg={ix.known ? undefined : 'rgba(229,72,77,0.06)'}>
          <Text fontSize="sm" fontWeight={600} color={ix.known ? tokens.text : tokens.bad}>
            {n + 1}. {ix.title}
          </Text>
          {ix.programName && ix.known && (
            <Text fontSize="xs" color={tokens.faint} mb={1}>
              {ix.programName}
            </Text>
          )}
          {ix.fields.map(f => (
            <Row key={f.label} label={f.label} value={f.value} />
          ))}
        </Box>
      ))}
    </Flex>
  );
}
