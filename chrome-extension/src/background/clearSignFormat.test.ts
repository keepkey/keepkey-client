import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ClearSignReportCard from '../../../pages/side-panel/src/approval/ClearSignReportCard';
import { describe, it, expect } from 'vitest';
// The helpers live with the side-panel card; this is the repo's only vitest runner.
import { decodedRows, shortDecimals, tidy } from '../../../pages/side-panel/src/approval/clearSignFormat';

describe('clearSignFormat', () => {
  it('truncates (never rounds) long decimals', () => {
    expect(shortDecimals('at least 0.107033467227354714 ETH')).toBe('at least 0.107033… ETH');
    expect(shortDecimals('0.1079999999')).toBe('0.107999…');
    expect(shortDecimals('300 USDC, 18:59')).toBe('300 USDC, 18:59');
  });

  it('shortens addresses but leaves other hex alone', () => {
    expect(tidy('to 0x909Ef6B32DfDc12CA86aA710b54c991af3C5F82E now')).toBe('to 0x909E…F82E now');
    expect(tidy('selector 0x3593564c')).toBe('selector 0x3593564c');
  });

  it('parses DECODED_FIELD rows and flags the signing account', () => {
    const rows = decodedRows([
      { code: 'RISK_MEDIUM', message: 'ignored' },
      { code: 'DECODED_FIELD', message: 'You pay: 300 USDC' },
      { code: 'DECODED_FIELD', message: 'Recipient: 0xabc (the signing account)' },
    ]);
    expect(rows).toEqual([
      { key: 'You pay', value: '300 USDC', isSigner: false },
      { key: 'Recipient', value: '0xabc', isSigner: true },
    ]);
  });
});

describe('ClearSign estimated network fees', () => {
  const render = (amount: string, makerPaysFee: boolean, asset = 'SOL') => {
    const report = {
      protectionLevel: 'P1',
      chain: asset === 'SOL' ? 'Solana' : 'Ethereum',
      simulation: { fee: { asset, amount } },
    };
    return renderToStaticMarkup(createElement(ClearSignReportCard, { report, makerPaysFee }));
  };
  it('labels the JupiterZ maker and converts the simulated lamports exactly', () => {
    const markup = render('15000', true);
    expect(markup).toContain('Maker network fee');
    expect(markup).toContain('0.000015 SOL');
    expect(markup).not.toContain('15000 SOL');
  });
  it('formats ordinary Solana fees without naming the maker', () => {
    const markup = render('1', false);
    expect(markup).toContain('Estimated fee');
    expect(markup).toContain('0.000000001 SOL');
    expect(markup).not.toContain('Maker network fee');
    expect(render('1000000000', false)).toContain('1 SOL');
    expect(render('18446744073709551615', false)).toContain('18446744073.709551615 SOL');
  });
  it('does not display malformed or oversized integers as SOL', () => {
    for (const value of ['-1', '15000.0', '18446744073709551616']) expect(render(value, true)).toContain('Unavailable');
  });
  it('leaves other chains fee labels as provided', () => {
    expect(render('10000', false, 'wei')).toContain('10000 wei');
  });
});
