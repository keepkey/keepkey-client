/** A spending limit is expressed in tokens by the user and base units on the wire. */
export type AllowanceReview = {
  token: string;
  spender: string;
  symbol: string | null;
  decimals: number | null;
  /** Present only for a known device display refusal. */
  incompatibleFirmware?: string;
  stage: 'choose' | 'review';
  baseUnits: string;
  amount: string;
};

export type AllowanceChoice = { source: 'original' } | { source: 'limit'; amount: string };

/** Exact decimal conversion in both the panel and worker. Never round, guess decimals or turn an empty input into a revoke. */
export function allowanceUnits(text: unknown, decimals: number | null): string | null {
  if (
    typeof text !== 'string' ||
    text.length > 80 ||
    decimals === null ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 36
  )
    return null;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return null;
  const value = BigInt(match[1] + fraction.padEnd(decimals, '0'));
  return value > BigInt(0) && value < BigInt('0x' + 'f'.repeat(64)) ? value.toString() : null;
}
