# Firmware handoff · Review a swap in one or two screens

**2026-12-14 · Proposed hardware requirement · Firmware owns the review. Desktop and BEX own integration and timing.**

**For the implemented two-step flow, start with the [firmware build and device QA handoff](firmware-solana-two-step-20261215.md).** This document describes the separate screen-count goal.

Target **one or two physical KeepKey screens and one deliberate hold per swap signature**, including the final confirmation. Apply the target across chains, whether the swap starts in Desktop or a browser. Start with Uniswap on Solana through Jupiter. Count every required page, including warnings, fees and pagination. Report every route that misses the target and why.

The [Solana compact review and delayed signing proposal](solana-compact-review-proposal.md) separates a firmware UI change from a new device protocol. Start on current hardware. [Offline reference tests](../../chrome-extension/src/background/chains/solanaSwapReview.test.ts) cover the public Jupiter example, a synthetic verified value flow, and the blockhash boundary. The [Vault handoff](vault-solana-swap-review.md) covers the local BEX checks and remaining Desktop work. The local firmware feature branch implements a two-step exchange for eligible Desktop transactions. It retains the existing review pages. The compact screen design below remains a separate goal.

## Why this matters

The user saw `-2003` on Uniswap with BEX 0.0.42 and Desktop 1.7.7. [Uniswap](https://support.uniswap.org/hc/en-us/articles/39829559404685-What-is-Solana) maps it to a Jupiter timeout. [Jupiter](https://github.com/jup-ag/docs/blob/main/swap/order-and-execute.mdx#transaction-validity) distinguishes a market maker's quote expiry from a Solana blockhash deadline. A [durable nonce](https://solana.com/developers/docs/core/transactions/durable-nonces) extends transaction validity but cannot extend the market maker's offer. Shorter review could help. We have no timing trace or transaction fixture from the failed attempt, so the contribution of firmware latency is unknown.

The user later reported a completed swap alongside an RFQ rejection (`-2004`). Track this separately from expiry and device latency. Follow the [Vault settlement checks](vault-solana-swap-review.md#check-settlement-before-suggesting-a-retry) before classifying the outcome.

**Start by capturing** a reproducible, non-broadcast Jupiter RFQ example with a test account. Identify which review branch it takes and record the actual pages. The existing Jupiter fixture below provides a baseline. The affected order may have used a different router or review path.

## What the device should show

Illustrative exact-input swap to an account the device can prove belongs to the signer. Values are synthetic. Verify layout with the device fonts.

| Screen | Visible content | Gesture |
| --- | --- | --- |
| 1 · Swap on Solana | Pay 0.5 SOL · Receive at least 70 USDC | Short press to continue |
| 2 · Confirm swap | To my account · Max fee 0.00001 SOL · verified route identity | Hold to sign |

Use one screen when all required details fit. For exact output, show **Pay at most** and **Receive**. Never substitute an estimate for an enforceable minimum or round away meaningful digits. Name the chain and distinguish the asset identities. Use “my account” only with ownership proof. Show external destinations in full, including the destination network for cross-chain swaps. Include material fees, separate debits and required certification provenance. Distinguish a priority fee from the total fee.

The last screen must contain meaningful transaction details and perform the existing final hold. Avoid a third generic signing prompt. A short press can only advance. Preserve cancellation at every step, require release before the final hold and never sign on timeout. Keep independent approvals, permits and separate signatures distinct. Count and report the total for the entire swap journey too.

## Firmware implementation

The [Desktop 1.7.7 firmware submodule](https://github.com/keepkey/keepkey-vault/tree/5f2d7f0b5bbd635724155afd85c227e23235bb52/modules) pins `296aa1e2c`. The references below use the newer [firmware alpha snapshot](https://github.com/BitHighlander/keepkey-firmware/tree/617ea9593f77e9110408dbbb6a776debd30c6552). Confirm the target branch and device firmware before implementation.

1. **Establish what can be verified.** In `lib/firmware/fsm_msg_solana.h`, trace `fsm_msgSolanaSignTx` through certified, native, runtime-schema and opaque review, then the unconditional final confirmation. In `lib/firmware/solana.c`, inspect `solana_buildIntentReview` and `solana_buildBundleReview`. The device must bind the displayed terms to the exact message being signed. A site name, simulation, host summary or familiar program ID cannot establish the terms.
2. **Cover the entire route.** For Jupiter v0, establish trusted lookup-table resolution, instruction coverage, verified mint identities and decimals, actual debit and minimum net credit, accounts, fee payer and any other signer roles. Account for wrapping SOL, account creation, rent, refunds, close destinations, tips and token fees. If the current decoder or certificate cannot establish a field, record the missing proof or decoder work. Keep the existing warnings or refusal until coverage exists.
3. **Plan the review before drawing it.** Collect the verified terms in bounded firmware memory. Combine only facts proven equivalent. Check both pages for pixel fit before presenting either. Preserve required disclosures from the existing review policy. Unknown actions, missing bounds, extra authority grants or text that cannot fit require expanded review or refusal. Never drop lookup keys, promote runtime annotations to certification, or count blind signing as a successful compact review.
4. **Reuse the interaction pattern.** See `confirm_pages` in `lib/firmware/app_confirm.c` for `review_immediate` and final `confirm`. Keep a single final authorization for the compact path and leave other paths intact. Check `SignMessage` parity where it recognizes transaction bytes. Validate on the 256 × 64 OLED, including icon and constant-power layout widths.

## Baselines and rollout

| Flow | Existing evidence and next work |
| --- | --- |
| Jupiter SOL → USDC | [RealJupiterSwapShowsHostLookupAccountsMarked](https://github.com/BitHighlander/keepkey-firmware/blob/617ea9593f77e9110408dbbb6a776debd30c6552/unittests/firmware/signed_metadata.cpp#L2904) expects **20 screens** with 41 unverified host lookup accounts and an unknown Jupiter instruction. Keep this negative control. Add a separately verified fixture with matching economic terms and assert one or two screens end to end. |
| EVM Uniswap Universal Router | `signed_metadata_build_ur_review` in `lib/firmware/signed_metadata.c` repeats both limits after the summary. `UniswapSwapReviewsWhoWhatLimitsFromCalldata` expects six metadata screens before separate fee review. Start with a plain swap. Keep the unlimited Permit2 fixture as a disclosure test. Preserve spender, cap, expiry, hooks and recipient. Finish streamed calldata validation before approval. |
| THORChain and MAYAChain | `MemoSwapNoFeeIsThreeScreens` counts only the THORChain memo. Trace `thorchain_parseConfirmMemo`, both chain FSMs and `ethereum_contracts/thortx.c`. Retain vault, destination, minimum, affiliate fee and refund terms. Preserve full memo review for unparsed fields. |
| Other routes | Inventory each shipping swap builder and hardware signing path. Record verified coverage, mandatory pages, holds, exceptions and owner. Track missing coverage separately from layout work. |

## Integration and acceptance

### BEX and Desktop

Preserve the original bytes through [BEX signing](https://github.com/keepkey/keepkey-client/blob/v0.0.42/chrome-extension/src/background/chains/solanaHandler.ts#L972-L1000) and [Desktop signing](https://github.com/keepkey/keepkey-vault/blob/5f2d7f0b5bbd635724155afd85c227e23235bb52/projects/keepkey-vault/src/bun/rest-api.ts#L3794-L3816). No nonce substitution, silent re-quote, automatic retry or change to slippage. A new order requires fresh review. BEX may never see Jupiter's expiry or execution result when the site submits the order. The separate delayed-signing proposal starts with eligible Desktop-built transactions only. Uniswap RFQs stay on the original-byte path.

### Regression tests

Use `kkconfirm_capture_start`, captured titles and bodies, and the final response in `unittests/firmware/signed_metadata.cpp`. Extend `solana.cpp`, `solana_bundle.cpp` and `thorchain.cpp`. For each supported exact-in/out fixture, assert the visible bounds, fees, destination, page count and final hold. Cancel on each page and assert no signature. Change one field at a time, including mint, recipient, fee, lookup evidence, approval, extra transfer and malformed input. Require corrected visible terms, expanded review or refusal as appropriate. Invalid proofs must still fail.

### Measure before and after

Record quote creation and expiry when supplied, BEX receipt, Desktop request, first device page, final hold, signature return and provider outcome when observable. Use elapsed times within each process and correlate with a test run ID. Report sample size, median and p95 review time, time outside firmware and `-2003` rate separately. Mark missing timestamps unknown. Keep credentials, personal account data and signed payloads out of logs.

### Evidence for sign-off

Attach firmware commit, device model and firmware version, Desktop and BEX builds, fixture IDs, before/after OLED captures and a route-by-route results table. Run the firmware unit suite and physical review with a test wallet. Use fixtures for automated checks. No live swaps or broadcasts are required. Report provider execution as untested unless independently observed.
