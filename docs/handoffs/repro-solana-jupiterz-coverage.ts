// Run from keepkey-client with node --import tsx docs/handoffs/repro-solana-jupiterz-coverage.ts
// Offline parser controls only. No device, live order, signing or network access.
import assert from 'node:assert/strict';
import { fixtures } from '../../chrome-extension/src/background/chains/fixtures/jupiterz.json';
import { readJupiterZOrder } from '../../chrome-extension/src/background/chains/solana-jupiterz';
import { parseSolanaWire } from '../../chrome-extension/src/background/chains/solanaTxSummary';

function check(wire: Uint8Array, count: number, expectedPay: 'SOL' | 'USDC' | undefined, label: string) {
  const parsed = parseSolanaWire(wire);
  assert.equal(parsed.rawIxs.length, count);
  const order = readJupiterZOrder(wire);
  assert.equal(order?.payAsset, expectedPay);
  console.log(`PASS  ${label}  |  ${count} instructions  |  ${order ? 'recognized' : 'expanded or refused'}`);
}

for (const asset of ['SOL', 'USDC'] as const) {
  const fixture = fixtures.find(f => !f.makerSigned && f.direction.startsWith(asset + ' to '));
  assert.ok(fixture);
  const wire = Uint8Array.from(Buffer.from(fixture.request.raw_tx, 'base64'));
  const parsed = parseSolanaWire(wire);
  assert.ok(wire.subarray(1, parsed.messageOffset).every(b => b === 0));
  check(wire, asset === 'SOL' ? 4 : 3, asset, `${asset} input control`);

  // Changing one opaque Fill suffix byte preserves size, instruction count and program IDs.
  const altered = wire.slice();
  assert.equal(parsed.lookupTables, 0);
  assert.equal(altered.at(-1), 0);
  altered[altered.length - 2] ^= 1;
  check(altered, parsed.rawIxs.length, undefined, `${asset} input with changed Fill suffix`);

  if (asset !== 'USDC') continue;
  // Fixed v0 fixture only. Both counts below came from QA. The extra instructions
  // are deliberately inert test data and make no claim about Uniswap's route.
  assert.ok(parsed.v0 && parsed.keys.length === 12);
  const countOffset = parsed.messageOffset + 5 + 32 * parsed.keys.length + 32;
  assert.equal(wire[countOffset], 3);
  const pid = parsed.rawIxs[2].pid;
  for (const count of [4, 7]) {
    const extras = Array.from({ length: count - 3 }, () => [pid, 0, 1, 0xff]).flat();
    const variant = Uint8Array.from([...wire.subarray(0, -1), ...extras, 0]);
    variant[countOffset] = count;
    check(variant, count, undefined, 'USDC input with synthetic unknown instructions');
  }
}
