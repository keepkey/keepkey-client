# Vault handoff for Solana swap review

**For KeepKey Desktop, hdwallet and device-protocol maintainers · 2026-12-14**

## Two-step signing on the local feature branch

The implementation is on `feat/solana-two-step`. Use these commits together. The Vault parent pins all three dependencies. Firmware pins the same protocol. Keep these changes out of published builds until device QA and protocol allocation review are complete.

| Repository | Signed commit | What changed |
| --- | --- | --- |
| device-protocol | `d634601` | Capability 36 and messages 758, 759 and 760. Existing signing commands keep their original meaning. |
| keepkey-firmware | `c233d1a58` | Verify and display the original transaction, issue a one-use challenge, verify the refreshed transaction and require final physical confirmation. |
| hdwallet | `ab43d6fc` | Check live capabilities, lock the transport across both phases, verify unchanged terms and drain cancellation on a failed refresh. |
| keepkey-vault | `da2082384` | Desktop orchestration, policy, simulation, fee and expiry checks, verification of the final signature and submission of the exact signed wire. Based on 1.7.7. |
| keepkey-client | `062ff3a` | Keep both external signing methods bound to the original dApp message, verify returned signatures and show supported Jupiter details. Based on 0.0.42. |

**Scope.** Desktop opts in only for a physical device advertising capability 36. The native SendForm uses a single-use reference to a locally checked SOL transfer. The swap flow uses an active Desktop quote lease. It accepts matching native SOL deposits that are not MAX, or certified Relay deposits that match the quoted recipient, programs, data, keys and privileges. A serialized order alone is insufficient. Relay instructions must allow Desktop to compile the deposit. Confirm that contract with the provider before release.

**Timing.** The initial device review retains the existing pages. The 30-second challenge window starts after review and includes the final physical hold. The host gets 15 seconds for the refresh. A poll, competing request, disconnect, lock, cancellation, expired quote or failed verification stops the flow. No automatic retry or blind fallback is permitted. The blockhash has its own validity height. A longer-lived blockhash cannot extend a provider quote.

**Browser boundary.** In the observed Pioneer profile, the two Uniswap requests used `solana_signTransaction` and took about 23.9 and 21.5 seconds. BEX returned signed bytes on this path. Submission belongs to the site or its provider. These observations cannot correlate a particular provider error to a chain outcome. The extension cannot enable the two-step flow by forwarding dApp options. Leave site orders, sponsored signatures, durable nonces and v1 on their existing paths.

**Remaining work.** Build and size the ARM image, check mixed-version pairs and test cancellation, expiration and final confirmation on hardware with no broadcast. Qualify the [compact device review](solana-compact-review-proposal.md) separately. This implementation makes no promise about the number of physical pages.

## What works with Desktop 1.7.7

The BEX changes on this branch use the existing API. **No Vault update is required to try this BEX review.** The public BEX 0.0.42 build predates these changes. Use [Vault v1.7.7](https://github.com/keepkey/keepkey-vault/tree/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault) at `5f2d7f0b5` as the compatibility baseline. Paths below are relative to `projects/keepkey-vault`.

| Boundary | Current BEX behavior and contract to preserve |
| --- | --- |
| Before approval | [solanaHandler.ts](../../chrome-extension/src/background/chains/solanaHandler.ts) parses the original legacy or v0 wire and checks the selected signer. It posts the same base64 `raw_tx` to `/solana/decode-transaction` and `/clearsign/report` in parallel. The report also receives `chain=solana` and `owner`. |
| Advisory review | [jupiterPreview](../../chrome-extension/src/background/chains/solanaJupiterPreview.ts) matches one Jupiter v6 V2 route with Vault's decoded instruction, fixed amount fields, fees, authority and mint roles. It distinguishes exact input from exact output. The [panel](../../pages/side-panel/src/approval/other/SolanaTxDetails.tsx) identifies Vault lookup data, preserves all instructions and warnings, and never turns the quote into a guaranteed bound. Missing or inconsistent data removes the preview. |
| Permission | Keep returning `solanaDecoded` or `solanaDecodeError`, `requiresBlindSigningConsent`, `firmwareCannotSign`, `altResolutionIncomplete` inside the decode, and any available fee bound. A P0 report or an explicit firmware refusal blocks signing. A successful decode alone promises nothing about the final device review. Preserve the certified lookup and independent device consent at signing. |
| Signing | BEX sends only the original `raw_tx` and selected `address_n` to `/solana/sign-transaction`. Return base64 `serializedTx` with only the selected signer's slot filled, the signature and the report for those bytes. [The BEX guard](../../chrome-extension/src/background/chains/solanaSignedWire.ts) checks every other byte and verifies Ed25519 before persisting success, returning bytes or broadcasting. A sponsor may occupy slot zero. Sign-only can leave other slots empty. Sending requires every signature to verify. |
| Report identity | [solana-effects.ts](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/solana-effects.ts#L181) normally hashes the message with SHA-256. The unavailable-simulation fallback at line 231 hashes the original full wire. BEX checks each available fingerprint against the requested bytes and compares the two reports. A mismatch stops BEX. A missing report remains unverified. Never substitute the signed wrapper hash or weaken the comparison to tolerate a changed blockhash. |

## Check settlement before suggesting a retry

The user reported a completed swap despite a Jupiter `-2004` message in Uniswap. We have no transaction ID tying that message to a particular attempt yet. [Jupiter's execution codes](https://github.com/jup-ag/docs/blob/main/swap/order-and-execute.mdx#execute-error-codes) distinguish an expired RFQ quote (`-2003`) from a rejected RFQ swap (`-2004`). Neither code proves that funds did or did not move. A [durable nonce](https://solana.com/docs/core/transactions/durable-nonces) cannot extend a maker's offer.

1. Keep the provider response, wallet signature and chain outcome separate. Identify the specific order by request ID when available. The site may submit a partially signed order and obtain the fee payer's signature later. BEX and Desktop may never receive the final transaction ID. Never use an empty slot or a secondary signer's signature as that ID.
2. When the final transaction ID is available, check [getSignatureStatuses](https://solana.com/docs/rpc/http/getsignaturestatuses) with history enabled on the correct cluster. If finalized with `err == null`, use [getTransaction](https://solana.com/docs/rpc/http/gettransaction) to match the expected wallet, input debit and output credit. A matching completed swap needs no retry. Keep the conflicting API response for diagnosis.
3. Treat a missing ID, a null lookup or a pending result as unresolved. Never automatically re-quote, re-sign or submit a second order. Only propose a fresh quote and new approval after ruling out settlement of the prior attempts.

Add a regression case for an API rejection followed by a matching finalized swap. Assert the UI reports completion and no second request is made. Also test an unrelated successful transaction and a sponsor whose signature is absent at wallet return.

## First Vault work item · qualify two-page device review

1. Replay `__tests__/fixtures/solana/jupiter-v0-lookup-tables.json` with the original signatures stripped. Match the BEX [fixture and panel tests](../../chrome-extension/src/background/chains/solanaSwapReview.test.ts). The message is 963 bytes. Instruction 7 of 8 is `sharedAccountsRouteV2`. The input is 39,272,743 wrapped SOL base units. The quoted output is 3,778,101 USDC base units at 100 bps slippage. Both mints come from lookup tables. These numbers describe one instruction and do not establish the net result.
2. Keep the current case as a negative control. It loads 41 addresses from four tables and has 17 static keys. Desktop 1.7.7 limits certified lookups to eight in `src/bun/solana-certified-lut.ts`. Host-resolved addresses and simulation estimates cannot replace authenticated evidence. Extend certified coverage jointly with firmware and the registry signer. Verify exact count, table indexes, writable then read-only order, proof scope and bounds before using any key. Test 8, 9 and 41 loaded addresses, overflow and reordered or missing keys.
3. Start the positive case with a simple exact-input swap that fits existing proof limits. In `src/bun/solana-certified-registry.ts`, preserve `prepareExternalSolanaProof`, `applyRestSolanaSigningGates` and the final exact-wire check in `buildRestSolanaSignRequest`. Supply independently verifiable route, mints, decimals, source and payout ownership, maximum debit, minimum net credit, fees, rent and refunds. Keep the expanded path for unknown effects, extra payouts, authority changes or unreadable terms. Reject bad proofs. Never accept a host flag that suppresses device pages.
4. Firmware owns page layout and the physical hold. Page one shows spend and minimum receipt. Page two shows destination, fee limit and provenance with one hold. Existing evidence may suffice for a subset. More complex routes require reviewed, versioned descriptor and lookup support. Check `src/bun/solana-certified-policy.ts` against generated protocol definitions. **Resolve the capability 33 collision** documented in the [device proposal](solana-compact-review-proposal.md#proposed-device-exchange) before integration. The conflicting lookup mapping is in a development snapshot, absent from 1.7.7.

## Desktop implementation and review checklist

[Ledger's two-step provider](https://developers.ledger.com/docs/ledger-wallet-provider/blockchains/solana#two-step-signing) is the reference. KeepKey refreshes after the verified review and before the final hold. The implementation lives in `src/bun/solana-two-step.ts`, `solana-two-step-swap.ts` and `solana-native-send.ts` alongside the existing signing code. No new REST endpoint or client-provided opt-in is needed for the first version.

- **Scope.** Start in `src/bun/swap.ts` at `buildRelaySolanaSwapTx`. Today it can refresh before proof lookup and separately plan a nonce rewrite for opaque routes. Keep those paths separate. Require a Desktop-built and Desktop-submitted route with explicit provider support, a valid quote window, one device signer, one empty signature slot, complete verification and a negotiated feature. Exclude RFQs, site-created orders, both BEX sign methods, existing signatures, durable nonces, v1 and uncertain submissions. Leave the existing REST gate in `src/bun/rest-api.ts` and `signSolanaWireTransaction` in `src/bun/solana-signing.ts` exact-byte only.
- **Start.** Use `createSwapQuoteLeases` in `src/bun/swap-quote-lease.ts`. Bind the claim to the wallet session, signer path, device, chain, route and immutable quote terms. Send a distinct `SolanaReviewStart` with the original message and evidence. A short press may return only a single-use `SolanaRefreshRequest` challenge. Keep it in memory and retain device ownership. An old device must never interpret this as a signing command.
- **Refresh.** Obtain a fresh blockhash and last valid block height from the intended cluster. Build the candidate with `replaceSolanaBlockhash` in `src/bun/solana-tx.ts`. Independently parse both messages. Only the 32-byte recent blockhash at the parser-derived offset may differ. Keep the original digest. Rebuild the report, resolve lookup accounts again and reacquire transaction-bound proofs for the final bytes. Check the same verified identities, fees, bounds and effects. An RPC simulation that replaces a blockhash has no authority to update the signing payload.
- **Finish.** Recheck session, quote and blockhash validity. Call the lease's `beforeSign` immediately before the signature-capable step. Send `SolanaReviewFinish` with challenge, final message and fresh evidence. Require the device to enforce the byte and intent checks itself, then show the final page and hold. Verify the returned signature against the final message, record both fingerprints with distinct roles, recheck validity and submit those exact bytes once. Always call `finish` and consume any attempted signature.
- **Abort.** Wire cancellation through the existing request signal, device owner and lease cleanup. Invalidate the challenge on timeout, reject, lock, session change, disconnect, competing command or mismatch. No silent retry through legacy or blind signing. If submission is uncertain, look up the original transaction ID before considering a new approval. Keep emulator frame access in `signing-review-session.ts` separate from authorization.

## Verification and delivery

Run `make test-solana` from the Vault root with its devkit installed. It isolates the nonce and two-step module mocks in separate processes. For additional regression coverage, run these commands from `projects/keepkey-vault`.

```sh
bun test src/bun/solana-{certified-lut,certified-policy,certified-registry,blockhash}.test.ts \
  __tests__/solana-{signing,hdwallet-contract,certified-routing,host-lut,rc15-replay}.test.ts \
  __tests__/{swap-quote-lease,device-timeout-recovery}.test.ts
```

- Cover old Desktop and device combinations, sponsored slot one, exact original bytes for site orders, existing nonce preservation, mismatched fingerprints, malformed proof, replay, changed recipient, changed fee, changed lookup keys, stale blockhash and expiry while reviewing. Assert zero signatures after cancellation and zero duplicate submissions.
- Record first and last physical page, hold count, elapsed device time, proof latency and overall request duration with test fixtures. Record quote expiry and provider outcome only where visible. Keep `-2003` separate from blockhash failures. Omit credentials, addresses, signed payloads and raw transaction logs. Use non-broadcast QA and manual physical confirmation. An emulator cannot certify the hardware experience.
- Return the protocol revision, supported firmware builds, negotiated capability, test results and page captures to BEX. Keep delayed signing disabled for external callers until a separate end-to-end review approves that contract.
