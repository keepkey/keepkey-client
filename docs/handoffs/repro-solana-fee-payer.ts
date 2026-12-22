// Run from projects/keepkey-vault with dependencies installed.
//   bun --no-env-file --install=disable /path/to/repro-solana-fee-payer.ts
// The script asserts the ccc275dcd defect. After a fix, replace the final
// fee-payer assertions with checks for the selected signer or withheld data.
// All addresses except the two program IDs are synthetic. No order is replayed.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

const src = (name: string) => import(resolve('src', name + '.ts'));
const endpoint = 'https://mock.invalid';
const calls: string[] = [];
const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const orderProgram = '61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH';
const key = (n: number) => Buffer.alloc(32, n);
const original = globalThis.fetch;
globalThis.fetch = (async () => {
  throw Error('Network disabled');
}) as typeof fetch;

try {
  const bs58 = (await import(Bun.resolveSync('bs58', process.cwd()))).default;
  const { serializeSolanaMessage, replaceSolanaBlockhash } = await src('bun/solana-tx');
  const { buildSolanaDecodedInfo } = await src('bun/solana-clearsign');
  const { simulateSolanaHoldings } = await src('bun/solana-outflow');
  const { formatSimulatedHoldings } = await src('shared/clearsign-risk');
  const { signingReviewGuide } = await src('shared/signing-review-guide');
  const { approvalSummary } = await src('shared/approval-summary');

  const [payer, signer, payerToken, signerToken] = [1, 2, 3, 4].map(n => bs58.encode(key(n)));
  const msg = serializeSolanaMessage({
    version: 'v0',
    header: { numRequiredSignatures: 2, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 2 },
    staticAccounts: [key(1), key(2), key(3), key(4), bs58.decode(tokenProgram), bs58.decode(orderProgram)],
    recentBlockhash: key(7),
    altEntries: [],
    // Opaque fixture bytes. This is deliberately not an executable order.
    instructions: [{ programIdIndex: 5, accountIndices: [0, 1, 2, 3, 4], data: Buffer.of(0xff) }],
  });
  const wire = Buffer.concat([Buffer.of(2), Buffer.alloc(128), msg]);
  assert.equal(replaceSolanaBlockhash(wire, key(8)), null);
  const raw = wire.toString('base64');
  const firmwareVersion = '7.17.0';
  const decoded = await buildSolanaDecodedInfo(raw, undefined, firmwareVersion);
  assert.equal(decoded.instructions[0].programId, orderProgram);
  assert.equal(decoded.instructions[0].status, 'unknown-program');

  const token = (owner: number, amount: bigint) => {
    const data = Buffer.alloc(165);
    key(10).copy(data, 0);
    key(owner).copy(data, 32);
    data.writeBigUInt64LE(amount, 64);
    return { data: [data.toString('base64'), 'base64'] };
  };
  const states = new Map<string, object>([
    [payer, { lamports: 17_000_000_000 }],
    [signer, { lamports: 2_000_000_000 }],
    [payerToken, token(1, 987n)],
    [signerToken, token(2, 123n)],
  ]);
  let watched: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.equal(url, endpoint);
    const { id, method, params } = JSON.parse(String(init.body));
    calls.push(method);
    let value;
    if (method === 'getTokenAccountsByOwner') {
      assert.ok([payer, signer].includes(params[0]));
      value = params[1].programId === tokenProgram ? [{ pubkey: params[0] === signer ? signerToken : payerToken }] : [];
    } else {
      assert.equal(method, 'simulateTransaction');
      assert.equal(params[0], raw);
      watched = params[1].accounts.addresses;
      value = { err: null, accounts: watched.map(address => states.get(address)) };
    }
    return Response.json({ jsonrpc: '2.0', id, result: { value } });
  }) as unknown as typeof fetch;

  // Mirror rest-api.ts. Vault passes the decoded transaction, but not the
  // derived signer, to the holdings helper. The approval header uses from.
  const holdings = await simulateSolanaHoldings(raw, decoded, { endpoint });
  const req = {
    method: '/solana/sign-transaction',
    chain: 'solana',
    firmwareVersion,
    from: signer,
    solanaDecoded: decoded,
    simulatedOutflow: holdings,
  };
  const account = signingReviewGuide(req).fields.find((f: { label: string }) => f.label === 'Account');
  const card = approvalSummary(req);
  const sentence = formatSimulatedHoldings(holdings);
  const stake = card.atStake.lines.join(' ');
  assert.equal(account.value, signer);
  assert.equal(card.what.unknown, true);
  assert.equal(card.atStake.badge, 'none');
  assert.equal(card.enterBlocked, true);
  assert.deepEqual(calls, ['getTokenAccountsByOwner', 'getTokenAccountsByOwner', 'simulateTransaction']);
  assert.deepEqual(watched, [payer, payerToken]);
  assert.equal(holdings.owner, payer);
  assert.notEqual(account.value, holdings.owner);
  assert.match(sentence, /your account .* would hold 17 SOL and 987 base units/);
  assert.ok(stake.includes('your account ' + payer + ' would hold 17 SOL and 987 base units'));
  assert.ok(!stake.includes('would hold 2 SOL'));
  console.log('REPRODUCED: transaction signer 1 in header, fee payer 0 labelled “your account” in At Stake.');
  console.log('Synthetic amounts displayed: 17 SOL / 987 raw units. Selected signer: 2 SOL / 123 raw units.');
  console.log('Unknown program, unverified card, refresh refused. Three mocked RPC calls. No signing or broadcast.');
} finally {
  globalThis.fetch = original;
}
