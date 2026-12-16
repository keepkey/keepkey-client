# Firmware handoff · Uniswap Solana compact review

**KeepKey firmware owns the device review. Vault and BEX need to supply route evidence first.** Investigate two USDC → SOL requests that opened expanded review on the physical device. Inventory other missing routes in both directions. Aim for two readable screens and one deliberate hold wherever the device can establish every material effect.

**First decision for the firmware worker** — classify each new example as an existing native match, a candidate for a new bounded native parser, a candidate for certified review, or a required fallback. Return the first failing check and the evidence needed to change that decision. Keep unknown routes on expanded review or refuse them.

## What happened on 15 December 2026

Uniswap requested `solana_signTransaction` through KeepKey Client 0.0.42.3 (`ba47567`), Vault 1.7.7 JupiterZ QA and Full alpha `d36397cf4`. Times below are São Paulo time (UTC−03).

| Case | Input → output | Instruction count | Result |
| --- | --- | ---: | --- |
| Supported control | USDC → SOL | 3 | Compute price, compute limit, exact JupiterZ Fill with maker-funded unwrap |
| Supported control | SOL → USDC | 4 | Compute price, compute limit, idempotent USDC account setup, exact Fill |
| A · 19:39:36 | USDC → SOL | 4 | No BEX JupiterZ match recorded. Vault found no local catalog match. Device showed expanded review. |
| B · 19:41:25 | USDC → SOL | 7 | Same outcome as A. |

The tester disconnected the device to dismiss each long review. Both requests ended in `LIBUSB_TRANSFER_ERROR` and BEX `-32603` before returning a signed transaction. The earlier Jupiter execution error `-2004` belongs to a separate investigation.

**Evidence limit.** We have counts and review outcomes. The instruction sequences, router, accounts, lookup usage and amounts for A and B are unknown. A four-instruction order can already be a valid swap in the opposite direction or an existing negative test with an extra debit. Do not infer either case from count alone.

## Where to start

The [native validator](https://github.com/BitHighlander/keepkey-firmware/blob/dd81ae3ab16cc45b8f9aa7496a4bf066fd73185e/lib/firmware/solana_jupiter.c#L93-L208) and [signing dispatcher](https://github.com/BitHighlander/keepkey-firmware/blob/dd81ae3ab16cc45b8f9aa7496a4bf066fd73185e/lib/firmware/fsm_msg_solana.h#L1309-L1348) are identical between the tested [alpha](https://github.com/BitHighlander/keepkey-firmware/commit/d36397cf4797245c3b56f02065f4f8c71a966b22) and the linked follow-up `dd81ae3ab`. Compare with the current firmware checkout before implementing changes.

- **Firmware** owns native eligibility and screen content. The existing parser selects the SOL-input candidate for four instructions. It requires the precise 504- or 495-byte message, two writable signers, 12 static keys, fixed roles, canonical derived accounts, exact budget and Fill fields, and no lookups. Changing the instruction-count check alone is unsafe. Keep the original single signing operation. Website orders cannot use the wallet-built blockhash refresh protocol.
- **Vault** should first produce sanitized structural examples. In the QA overlay at `keepkey-vault-v11/docs/handoffs/jupiterz-alpha-20261215/vault-ccc275dcd.patch`, see `projects/keepkey-vault/src/shared/solana-jupiterz.ts` and `src/bun/solana-certified-registry.ts`. Recognized native orders skip schema discovery. The catalog miss on A and B happened locally before proof lookup. A compatible certified schema may help a separate route, but cannot select the native two-screen path.
- **BEX** should classify each example independently in `chrome-extension/src/background/chains/solana-jupiterz.ts` and compare the Vault result in `solanaHandler.ts`. Explain expanded review before sending a request to the device. Preserve P1 and unknown-program warnings. Publish new device guidance only for tested firmware revisions and hashes.

## Broader coverage sweep

Use the [coverage worksheet](solana-review-coverage-20261215.csv) to track known controls, observed gaps and untested candidates. Add one row per distinct layout. Keep the source of each observation explicit.

1. Collect structural observations at unsigned preview, before any approval. Group by ordered program family and instruction type. Record version, counts, data lengths, signer/writable roles, fee payer role, account aliases by index, lookup counts, setup/cleanup steps and the first failed predicate per layer. Label unknown data explicitly. Exclude keys, addresses, amounts, identifiers, transaction bytes, signatures and credentials.
2. Build synthetic fixtures with fresh test identities and dummy blockhashes. Re-derive token accounts and program-derived addresses. Keep the account relationships and instruction order. Mark A and B as **awaiting examples** until a matching structure is observed. Never replay a live order.
3. Cover both directions, maker pending and present, account creation versus existing accounts, native SOL versus wrapped SOL, alternate compute budgets, extra transfers or tips, exact input versus exact output, fee suffixes and lookup tables. Separate JupiterZ Order Engine, Jupiter router and unknown programs. These are search targets, not diagnoses of A or B.
4. For each proposed compact layout verify all programs, instructions, signers, mint identities, debit limits, minimum or exact credit, recipient, fees, rent, account closures, authorities and expiry. Reject substitutions and unexplained effects. Never discard instructions, silently re-quote or change the message. If material terms cannot fit legibly, keep expanded review.

## Regression checks and return package

Start with the [firmware fixture builder](https://github.com/BitHighlander/keepkey-firmware/blob/dd81ae3ab16cc45b8f9aa7496a4bf066fd73185e/scripts/emulator/solana/test_jupiter_rfq.py#L68-L118). Preserve `test_usdc_to_sol_with_temporary_wsol`, `test_sol_to_usdc_with_ata_creation` and [`test_unexpected_transfer`](https://github.com/BitHighlander/keepkey-firmware/blob/dd81ae3ab16cc45b8f9aa7496a4bf066fd73185e/scripts/emulator/solana/test_jupiter_rfq.py#L425-L429). For every proposed positive fixture, change one effect at a time. Verify that an unknown instruction, redirected output, changed signer, unverified lookup, altered suffix or extra debit cannot receive the trusted short review.

Run the [offline parser controls](repro-solana-jupiterz-coverage.ts) from the KeepKey Client checkout with installed dependencies. The ZIP preserves the paths under `docs/handoffs/`. The script imports the checkout's BEX parsers and existing synthetic fixtures.

```sh
node --import tsx docs/handoffs/repro-solana-jupiterz-coverage.ts
cd chrome-extension
../node_modules/.bin/vitest run src/background/chains/jupiterzReview.test.ts src/injected/solana-jupiterz.test.ts --silent
```

Six synthetic parser checks and 77 BEX tests passed on the baseline. The synthetic four- and seven-instruction variants contain invented unknown instructions. They test fallback only. They do not reproduce the missing routes or establish physical-device coverage.

Return a table of route, direction, fixture, first failed check, firmware decision, Vault/BEX agreement, screen count and disposition. Attach offline test results, both screen captures for each supported layout and the tested firmware revision and build hash. Verify cancellation on either screen, release before final hold and no signature after cancellation. Confirm sign-only preserves all other signature slots and every message byte. Use a dedicated test device for physical verification. Unsigned alpha installation wipes storage. Keep live submission outside this test.
