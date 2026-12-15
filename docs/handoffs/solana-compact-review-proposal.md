# Solana swap review on existing KeepKey hardware

**Decision proposed for firmware, device-protocol, Desktop and BEX · 2026-12-14**

Two-step signing is implemented locally for native SOL sends and eligible built-in swap deposits in Desktop and BEX. See the [commit list and QA gates](vault-solana-swap-review.md#two-step-signing-on-the-local-feature-branch). Compact physical review remains a separate proposal. Keep the current board and display for both experiments. The [cross-chain requirement](firmware-swap-review-20261214.md) counts physical pages and holds, even when the decoder identifies a single swap.

| Case | Device review | Message to sign |
| --- | --- | --- |
| Verified swap with fully accounted effects | Target two pages, one final hold | Original by default |
| Uniswap or Jupiter market-maker order, co-signed transaction, or site expecting exact bytes | Same review rules | Original only. An expired order needs a new quote and approval |
| Wallet-built swap with explicit refresh support and no other signers | Two pages with a refresh between them, if all checks pass | Only the recent blockhash may differ |
| Durable nonce transaction | Keep nonce and authority disclosure | Original only |
| Unverified accounts or extra effects | Expanded review with existing warnings, or refusal under existing policy | No delayed signing |
| Invalid proof or malformed message | Refuse | None |

Jupiter [`-2003`](https://github.com/jup-ag/docs/blob/main/swap/order-and-execute.mdx#execute-error-codes) means the market maker's quote expired. Neither a new blockhash nor a durable nonce renews it. Treat faster review as a hypothesis for this error. Measure how much time the device actually consumes.

## 1. Combine verified effects on the device

[Ledger's implementation](https://www.ledger.com/blog-solana-clear-signing?sitelearn=1) uses instruction descriptions and follows the movement of assets across instructions. Use [sRFC 39](https://github.com/solana-foundation/SRFCs/discussions/4) and [sRFC 41](https://github.com/solana-foundation/SRFCs/discussions/12) as design references. Both are proposals. Keep KeepKey's trust roots and review policy. A single financial action may still need several pages.

**First firmware change.** In [`solana.c`](https://github.com/BitHighlander/keepkey-firmware/blob/617ea9593f77e9110408dbbb6a776debd30c6552/lib/firmware/solana.c#L2698), collect verified terms before emitting pages in `solana_buildIntentReview` and `solana_buildBundleReview`. Reuse native decoders, signed metadata, fee calculation and existing proof checks. Preserve the expanded renderer. Start with a simple exact-input swap whose source, destination, mints, fees and enforceable output bound are all verifiable.

1. Derive each instruction's input and output accounts, ownership, mint, units, amount bound and other effects from validated data. Track every writable account and instruction index. Reject any incomplete or ambiguous matching. A host-provided summary is advisory.
2. Connect a producer to a consumer only when the account, token and integer amount agree. Keep units attached to amounts. Allow SOL wrapping only via verified native instructions and a fully accounted temporary account. A pre-existing account, symbolic balance or unexplained write requires more review.
3. Fold setup and cleanup into the swap only if the signer owns the account, every debit is covered, and all refunds and rent go to the verified destination. Preserve separate charges, approvals and authority changes. Never render a quoted output as an enforceable minimum.
4. Compute the full review before the first page. Render compactly only if every required term fits. Page one shows the debit and minimum net credit. Page two shows destination, fee bound and provenance with the physical signing hold. Keep all instructions in the signed message.

For the first increment, deduplicate terms already verified by the firmware. New instruction relationships that existing schemas cannot prove need a versioned, root-certified descriptor extension and coverage in the registry compiler. Older firmware must reject unsupported semantics. No wallet field may request suppression of device warnings.

### The real Jupiter gap

The [public Jupiter vector](https://github.com/BitHighlander/keepkey-firmware/blob/617ea9593f77e9110408dbbb6a776debd30c6552/unittests/firmware/solana_real_vectors.h#L7) contains eight instructions, 17 static keys and 41 addresses from four lookup tables. The [firmware snapshot](https://github.com/BitHighlander/keepkey-firmware/blob/617ea9593f77e9110408dbbb6a776debd30c6552/include/keepkey/firmware/solana.h#L34) can parse 64 total accounts but accepts eight attested lookup keys. [Desktop 1.7.7](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/solana-certified-lut.ts) has the same certified limit. The 20-page fixture also contains an unknown Jupiter instruction. Raising a count alone cannot qualify it.

Propose a jointly versioned increase in certified coverage. Hash the complete ordered lookup list incrementally, reuse the parsed account buffer and check the exact expected count, writable/read-only order and message-bound proof before using any address. Test 8, 9 and 41 keys, the total account boundary, reordered indexes and incomplete lists. Reject overflow. Independently certify the actual router instruction, including its amount semantics and side effects. Keep the original 41-key unverified case as a negative control.

## 2. Refresh a blockhash during review

[Ledger's provider](https://developers.ledger.com/docs/ledger-wallet-provider/blockchains/solana#two-step-signing) refreshes after approval. For KeepKey, **refresh after the verified review and before the final hold**. This lets the user authorize the final transaction once, with no stored permission to sign after leaving the review. If the refresh takes too long, abort. A third-party site must never opt itself in through arbitrary request parameters.

**Eligibility for the first version.** Require a wallet-built native transfer or an explicit Desktop-built swap route that accepts refreshed bytes, an unlocked device with negotiated support, a canonical legacy or v0 transaction, one required signer owned by the device, an empty signature slot, complete verification and a known-valid provider window where applicable. Exclude RFQs, durable nonces, version 1, unknown submission contracts, existing signatures, uncertain broadcasts and both BEX dApp signing methods. Do not advertise support based on version strings.

### Device exchange on the feature branch

Keep the existing `SolanaSignTx` unchanged. The local protocol uses capability 36 and distinct message IDs 758 through 760. Confirm the allocation before release. Older devices might ignore an optional prepare flag and sign immediately. Leave reserved field 8 untouched.

**Check mixed-version builds.** Firmware `617ea9593` pins device-protocol `b5703884`, where capability 33 means `CAPABILITY_UNVERIFIED_TX_CONFIRM`. The local Desktop development copy of `solana-certified-policy.ts` uses 33 for `CAPABILITY_SOLANA_CERTIFIED_LUT_20`. The [1.7.7 release file](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/solana-certified-policy.ts) does not contain this mapping. Generate both clients from the same registry and test mixed versions. Never infer a larger lookup limit or delayed signing from 33.

| Step | Required behavior |
| --- | --- |
| `SolanaReviewStart` | Device parses the original message, verifies all evidence, derives the signer and checks eligibility. Complete the existing review pages. Start cannot produce a signature. |
| `SolanaRefreshRequest` | Return a fresh one-use challenge only. Keep a bounded commitment in volatile memory tied to this workflow, key path, derived signer, network context, verified terms, account identities, fee limits, descriptor identities, message version, length and original bytes. Never retain a private key. |
| `SolanaReviewFinish` | Desktop fetches a fresh blockhash and its validity height, rebuilds the report and obtains fresh transaction-bound evidence. Send the challenge, complete updated message and proofs. The device independently parses it and compares all immutable bytes and verified effects before showing the final confirmation. |
| `SolanaSignedTx` | Require the full physical hold and release. Consume the session once. Sign the exact updated message. Desktop verifies the signature against those bytes, checks the actual fingerprint and submits those same bytes once. |

**Byte invariant.** Firmware derives the [32-byte blockhash field](https://solana.com/developers/docs/core/transactions/transaction-structure) independently in both messages. Require identical offset, length and format. Bind the prefix and suffix with explicit lengths and a protocol-specific domain. Never accept a host-supplied mask. Preserve the original exact hash separately. Reverify proof scope, lookup keys, authorities, fees and all displayed terms. A fresh signature over an attestation may change, its meaning must not. A byte comparison alone cannot prove RPC freshness or price validity.

**Failure behavior.** Any mismatch, stale challenge, invalid proof, lock, cancel, initialization, timeout, transport loss or competing workflow clears the session. Integrate with `fsm_workflowInProgress`, `keepkey_before_message_dispatch` and `fsm_abort_signing_workflows` in `lib/firmware/fsm.c`. Never silently retry through legacy or blind signing. Never replace a transaction after an uncertain submission. A new attempt requires fresh review.

**Existing nonce accounts.** Keep the durable nonce value and first nonce-advance instruction intact. A nonce account has its own authority, cost and cancellation rules. Creating one or injecting its instructions is outside both changes. Do not change a site's market-maker order into a wallet-routed swap.

### Desktop and BEX boundaries

See the [Vault implementation handoff](vault-solana-swap-review.md) for the current BEX contract, integration points and regression plan.

Desktop's [`replaceSolanaBlockhash`](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/solana-tx.ts#L90-L106) can construct a candidate. [The ClearSign report](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/solana-effects.ts#L181) and [certified request](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/solana-certified-registry.ts#L344-L378) are bound to specific bytes. Fetch new evidence before proceeding. A simulated blockhash replacement does not update the signing payload.

The BEX feature branch keeps [`assertMatchingClearSignReport`](../../chrome-extension/src/background/clearSignReport.ts) and the original dApp message unchanged. The side panel uses [separate negotiated routes](vault-solana-swap-review.md#paired-client-api) for native SOL sends and eligible built-in swaps. The submitter verifies the final message, signature and refreshed evidence. Never loosen fingerprint equality to make this work.

## 3. Hardware decision and acceptance

**No board revision proposed yet.** First profile the existing 256 × 64 screen, flash and SRAM. The [linker](https://github.com/BitHighlander/keepkey-firmware/blob/617ea9593f77e9110408dbbb6a776debd30c6552/tools/firmware/keepkey.ld) caps confidential data at 32 KiB and reserves at least 16 KiB between static storage and stack top. Measure peak stack during parsing, proof verification and drawing on the target build. Check pixel fit in normal, icon and constant-power layouts. Keep expanded review if required details overflow. Consider a larger display or more memory only with measured evidence that bounded processing and layout changes cannot meet the target.

**Offline checks.** Run from the BEX repository root.

```sh
cd chrome-extension
../node_modules/.bin/vitest run src/background/chains/solanaSwapReview.test.ts src/background/chains/solanaTxSummary.test.ts
```

The [reference cases](../../chrome-extension/src/background/chains/solanaSwapReview.test.ts) exercise BEX's warnings on the public fixture, a synthetic exact-input reducer and byte mutations. The fixture's 963-byte message has a blockhash at offset 549. These offsets apply only to that fixture. Its 931 other positions were individually mutated in the test. The fixture is ineligible for delayed signing.

**Required before enabling either path.** Capture before/after OLED pages, hold counts, latency and memory usage. Verify cancellation on every page and old-client compatibility. Exercise exact-output, non-self recipients, extra fees and authority changes. For delayed signing, test replay, wrong path, modified lookup list, stale proof, expiry after page one, disconnect and cancellation. Confirm that the returned signature verifies only on the final bytes. Use test wallets and non-broadcast fixtures. Report market-maker timeouts separately from blockhash failures.
