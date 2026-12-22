import { describe, expect, it } from 'vitest';
import { allowanceUnits } from '../../../../packages/shared/lib/utils/allowanceLimit';
import { describeIssue } from './issueDescription';

describe('allowance review', () => {
  it.each([
    ['1.25', 6, '1250000'],
    ['0.000000000000000001', 18, '1'],
    ['1', 0, '1'],
    ['0.00000001', 8, '1'],
    ['9007199254740993.01', 2, '900719925474099301'],
  ] as const)('keeps exact base units for %s', (amount, decimals, expected) => {
    expect(allowanceUnits(amount, decimals)).toBe(expected);
  });
  it.each(['', ' ', '0', '0.0', '-1', '+1', '1e5', '1,25', '0.0000001', '1.', '0x01', '1.25 ETH'])(
    'blocks invalid limits %s',
    value => {
      expect(allowanceUnits(value, 6)).toBeNull();
    },
  );
  it('explains the device refusal without a restart or a retry', () => {
    const issue = describeIssue('KeepKey could not display the unlimited allowance.');
    expect(issue.icon).toBe('blocked');
    expect(issue.description).toContain('spending limit');
  });
  it('keeps unknown broadcast status ahead of display errors', () => {
    expect(describeIssue('KeepKey could not display the unlimited allowance.', 'broadcast_unknown').icon).toBe(
      'uncertain',
    );
  });
});
