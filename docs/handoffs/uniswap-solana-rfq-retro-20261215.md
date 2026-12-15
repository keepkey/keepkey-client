# Uniswap USDC → SOL on Solana

**Review of the 15 December 2026 test · Hold release claims for this path**

The goal was to review the swap in plain language and finish signing with a fresh transaction. We tested a different route and communicated readiness too broadly. The user reached an unverified Desktop review, followed by a rejection that the extension printed as a raw HTTP failure. The new extension build fixes that last screen. The swap review still needs work.

## What the evidence supports

| Question | Finding |
| --- | --- |
| Why was there no two-step prompt? | In BEX `d08c7ae` (0.0.42.1), both website signing methods freeze the supplied transaction and call `/solana/sign-transaction`. The two-step paths cover eligible native sends and Desktop-built swaps in the extension. Tests explicitly keep website requests on the original bytes. |
| Why was the action unknown? | The program on screen matches [Jupiter Order Engine settlement](https://developers.jup.ag/docs/swap/routing/rfq/v1/settlement.md) for requests for quote (RFQ). The extension preview recognizes four Jupiter v6 router variants. The existing test exercises wrapped SOL → USDC through `sharedAccountsRouteV2`. The QA Vault decoder reports this Order Engine program as unknown. No matched device schema was demonstrated. |
| Why were two different accounts shown? | The header uses the derived signer. A separate projected-holdings calculation follows the first account and labels it “your account”. That account pays the fee and may belong to someone else. The discrepancy is reproducible offline on both Desktop builds. |
| What does the rejection establish? | The response reports a declined signing request. In Vault QA, a review timeout can also return the same 403 and text. The screenshot supplies no evidence of a broadcast or of the outcome of any previous swap. |

The reported pair and direction came from the tester. The screenshots do not establish the order’s exact instruction variant, maker, signer slots, expected output or whether the site requested sign-only or sign-and-send. We did not collect or replay the original order.

## What QA missed

The [physical-device checks](vault-solana-alpha-qa-20261215.md) established that the 7.17.0 alpha (`c323d57a`) advertised capability 36 and Vault QA (`ccc275dcd`) offered two-step signing. The 1.7.7 release build lacked the route. Those checks ended before signing. A successful capability request and a native SOL transfer test cannot establish support for a third-party swap.

[Solana’s transaction format](https://solana.com/developers/docs/core/transactions/transaction-structure) puts the recent blockhash inside the signed message. Changing it invalidates existing signatures. For a website order, refresh needs a supported path from the order provider and fresh signatures over the same final bytes. A blockhash change alone cannot renew a quote. Decoding a fixed order is a separate feature that can be tested first.

## Vault handoff

1. **Fix ownership before the next device test.** In `src/bun/rest-api.ts` pass the derived, validated signer into `simulateSolanaHoldings` for signing and handle decode-only requests without an authenticated owner conservatively. In `src/bun/solana-outflow.ts` around line 289, replace the assumption that static key zero owns the wallet. Track the signer’s native and token accounts. In `src/shared/clearsign-risk.ts` only attribute holdings to the user when the owner matches. Otherwise omit the projection. Separate network fee payer, wallet debit and projected balance.
2. **Decode the exact route.** Use a sanitized, non-executable fixture matching the Order Engine instruction version and account layout. Validate signer roles, input mint and maximum debit, output mint and minimum credit, destination, any native SOL unwrap, expiry, fees and all other effects. Reject contradictory details and keep unsupported variants unverified. A recognized program ID or a simulation by itself cannot authenticate the terms. Check device schema support against those exact bytes before deciding on any firmware change.
3. **Separate approval outcomes.** In `src/bun/rest-api.ts` around lines 2691–2698, return distinct machine-readable rejection, timeout and policy codes. Preserve the existing fallback for old clients.

### Offline reproduction

From `projects/keepkey-vault` with its dependencies installed, run `bun --no-env-file --install=disable /path/to/repro-solana-fee-payer.ts`. The [script](repro-solana-fee-payer.ts) uses two synthetic signers, inert instruction data and three mocked RPC calls. It opens no wallet and sends no transaction.

| Fixture | Selected signer, slot 1 | Fee payer, slot 0 |
| --- | --- | --- |
| Synthetic projected balances | 2 SOL and 123 raw token units | 17 SOL and 987 raw token units |
| Existing UI | Header account | Amounts described as belonging to the user |
| Required UI | Matched signer’s projection or no projection | Only labeled separately as the fee payer |

The script reproduced the defect on `5f2d7f0b5` and `ccc275dcd`. It asserts the defective behavior for reproducibility. When correcting Vault, invert those assertions in the regression suite. Include a matching-payer control, missing owner, nonzero signer index, lookup table and token-owner mismatch.

## BEX handoff

- **Fixed in `9ac891a`, local QA 0.0.42.2.** The panel presents a declined request with the network, site hostname, operation and close action. It keeps raw API bodies off the card. Recognized Solana signing refusals reach the website as code 4001. An unknown 403 stays blocked. An uncertain submission keeps the transaction ID when available and points to history. Closing the card leaves unrelated requests intact.
- **Still required.** Add an Order Engine fixture for USDC → native SOL under both website methods in `chrome-extension/src/background/chains/solanaSwapReview.test.ts`. Test the actual program separately from `solanaJupiterPreview.ts` router cases. Compare Desktop findings with the message before rendering a summary. Preserve other signatures and disallow website-requested blockhash substitution.
- **Release checks.** Independently verify a cancellation-only native transfer, a Desktop-built eligible swap and a website RFQ. Capture the request type, program, signer index, fee payer relationship, review status and screen count without addresses or transaction bytes. Stop at any opaque approval. Require agreement among BEX, Vault and the device on the terms before advertising ClearSign. Never retry an uncertain submission automatically.

No production release or firmware change is part of this QA build.
