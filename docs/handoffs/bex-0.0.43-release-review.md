# BEX 0.0.43 release review

Updated 22 December 2026 on local `develop` at `6c50624` with additional working-tree changes. The Chrome QA archive is `keepkey-client-0.0.43-chrome-swap-balance.zip`. The `swap-address` archive can stop a funded ETH swap after one bad RPC reply. The `eth-swap` archive can miss a Solana, Tron or TON swap address after a locked start. The earlier `exact-swap` archive blocks ETH → SOL. Identify this build by the accompanying SHA-256 file. No release tag, remote merge or store submission was made.

## Wallet behavior

Vault’s paired `GET /api/v2/devices/active` describes its attached device. The UI may also show a separate watch-only portfolio. BEX does not change that Vault selection. While the worker is running, it checks the active device on the five-second health poll. The slower check compares a cached primary ETH account or Bitcoin public key. This also runs on unlock and manual refresh. A passphrase change can keep the same device ID. Vault provides no wallet-session identifier on this endpoint, so detection depends on the next account check.

The explicit Settings command first releases old accounts and views. It requires the same ready device on both sides of a foreground public-key read. Only the extension side panel may request that read, device address display or the full storage reset. The old wallet remains unavailable after a conflicting or empty reply. The device label and firmware metadata may take another poll to appear.

Once a switch is detected, stale reviews and delayed account replies are rejected. BEX sends an empty account change to tabs, without broadcasting the replacement wallet. This does not revoke site permissions or recall requests already sent to Vault or a network. A site that actively queries accounts can get the current address.

## Open PRs reviewed

All five open PRs targeted `develop` and had green checks on their own heads. Those checks do not cover this combined candidate.

| PR | Disposition in this candidate |
| --- | --- |
| [#194](https://github.com/keepkey/keepkey-client/pull/194) | The newer outcome card already archives failed requests. Cancellation now also archives before restarting. The order-specific JupiterZ cancellation path stays separate. |
| [#190](https://github.com/keepkey/keepkey-client/pull/190) | Removed the side panel’s direct Axios dependency. Desktop reachability uses a bounded native fetch to the health endpoint. |
| [#191](https://github.com/keepkey/keepkey-client/pull/191) | Left the development-only tslib bump for a separate dependency update to avoid unrelated lockfile changes. |
| [#189](https://github.com/keepkey/keepkey-client/pull/189) and [#192](https://github.com/keepkey/keepkey-client/pull/192) | Each updates one WebdriverIO package to v10 while the rest stay on v9. Review together with the rest of the physical test runner. |

## Portfolio and address checks

Home previously hid zero-balance chains while always retaining Zcash. Home now uses the supported catalog and distinguishes a missing amount from a confirmed zero. A hidden chain still contributes to the wallet total. Changing visibility leaves the custom RPC registry alone.

The 3D device is the default view. The animated preview uses temporary angles from the active page when Chrome allows the existing content script to run. The address comparison sheet uses a stationary preview of the requested address. It does not stream the device screen.

Regression testing found a stale Copy action after account and chain changes, native quantities displayed as token amounts, and a first-account balance fallback in Send. The worker, detail page and Receive now check the selected account and path. A missing account keeps the Receive picker available. The header does not offer extended keys for copying.

## Solana Receive

Desktop can return HTTP 200 for the Ethereum account batch and HTTP 423 with `DEVICE_ACCESS_REQUIRED` for the separate cached Solana address. Opening Receive from an asset, changing assets inside Receive and choosing **Try again** now request the missing account from an unlocked KeepKey. The worker checks the current wallet before and after that read. A late prefetch refreshes the selected account list on the next Receive action. Background checks never request a device display.

To reproduce, start Desktop with a cold Solana cache and an unlocked device. Open Solana from Home, choose **Receive**, then compare the address on the KeepKey. Repeat from Ethereum's Receive picker. A locked device without a cached address should offer **Try again** without showing a previous QR.

## Uniswap and unlimited approvals

The combined candidate includes the work from `a5f8003` and a correction for missing token metadata. A matching direct approval remains visible even if the token metadata RPC fails. Ethereum USDT has six decimals in the mainnet firmware token table. A conflicting decimal count disables editing. Other token contracts require their own chain-specific metadata to enable editing. The exact maximum always requires an explicit decision.

On 22 December the Ethereum USDT → Permit2 request reached Vault 1.7.8 with the original maximum after a gas-only change. The device returned failure 3, “Ethereum amount too large”, without a signature. Vault closed the signing dialog and continued serving health requests. This diagnosis covers the identified approvals only.

The stock 7.14.2 display routine formatted the maximum in a 32-byte numeric buffer before checking its special meaning. The client disables that specific unsupported choice when it detects the affected firmware. A separate firmware backport for review handles the exact maximum before formatting and displays the full spender. It must ship under a new firmware version. The client ZIP contains no firmware. The development build is test evidence only. Consult the [official release status](https://docs.keepkey.com/docs/firmware/release-status) for available firmware.

The emulator checks covered 25 cases on stock 7.14.2, the local backport and development firmware at `7e9de0170`. They checked 36 display frames, signed bytes, cancellation, ordinary limits, revocation, maximum minus one and transfers. An offline integration test paired the packaged panel and worker with Vault 1.7.8 report code, simulated RPC replies and libkkemu. The full maximum survived a gas-only change on development firmware. Stock 7.14.2 supported the explicit 1.25 USDT fixture. A changed spender, stale report and second-card cancellation stopped signing. There was no live submission.

## In-app swaps

The ETH source account is read from the current wallet, checked against the live balance and carried through the Desktop quote and review. Home starts at account zero. To use a different account, open Swap from that account’s asset page. An estimated gas reserve based on the Vault 1.7.8 Ethereum deposit defaults and current RPC fee data applies to Max and manual inputs. The panel checks the balance again on confirmation. Routes can use different gas limits. Desktop performs the final balance check.

**Desktop dependency.** Vault 1.7.8 can resize unsigned native EVM deposits after a fixed order is quoted. When value plus gas exceeds balance, its transaction builder can send a partial deposit. Max can also increase the value. The tracker records the requested amount and maps incomplete deposits to Confirming. On Ethereum mainnet the worker now checks the quoted source account immediately before execution. It requires the exact value plus twice the worst-case gas (at least 150,000 units at 3 gwei), no pending transaction and a readable balance and fee. Below that, nothing is sent to Desktop. The unpatched 1.7.8 builder signed the exact amount at this threshold, including after the fee doubled, and reproduced the original 0.01615011 ETH shortfall. A balance drop or a larger fee jump between the check and the build can still cause a reduction, so compare the amount on the KeepKey. Native deposits from other EVM chains remain blocked. Existing Desktop-signed deposit reviews remain supported. The worker checks each native deposit against the original amount and requires a single matching, unexpired quote for execution.

The [companion Desktop patch](vault-1.7.8-exact-swap-deposit.patch) applies to Vault `93df5c835`. It requires the native deposit value to match the order and satisfy the minimum. Preview and signing reject a gas shortfall instead of resizing the transfer. The Desktop quote issuer sets `exactEvmDepositValue: true` for eligible deposits. The extension never sends that field to authorize an execution. The patch passed 138 offline Vault tests across eight suites. It remains unshipped and is no longer required for Ethereum deposits. Before enabling other chains, verify the patched Desktop with a test device and confirm that inadequate funding cannot reach signing.

Only the matching native ETH relay balance refusal is classified as insufficient funds before signing. An ambiguous response still leads to History. **Check status** requests a fresh status for that deposit without executing a swap. For pending NEAR Intents ETH → SOL orders, it uses the transaction hash with the configured Ethereum RPC to check the deposit value and matching receipt. It does not infer the outstanding balance, a refund or a completed payout. The controller checks the Desktop quote deadline on review and confirmation.

**Refund tracking.** A refunded ETH → SOL order can remain Confirming in Desktop 1.7.8. The provider explorer displayed the Ethereum refund under both refund and destination transactions. The stock classifier looks for a second origin hash. The [separate refund patch](vault-1.7.8-near-refund.patch) handles a single source-chain return in the destination list on an otherwise matching refunded order. It rejects mixed evidence and keeps the SOL payout checks intact. The test reproduces the explorer layout with a synthetic status response. Before shipping, replay the actual provider response on a test build and verify that the existing record changes to Refunded with the Ethereum return hash. Do not resubmit the order.

Both patches applied together to a clean Vault 1.7.8 source copy. All 147 tests in nine offline suites passed. Neither patch is installed by the extension. No change was made to the live Desktop database.

Packaged panel simulations checked a stale portfolio, Max, insufficient gas, a balance drop at confirmation, a Desktop balance refusal and an ambiguous response followed by a history rescan. The two execution simulations each sent one request to the mock. The packaged worker rejected the stock Vault lease and allowed one synthetic execution with the original amount on a patched lease. No real swap was initiated by the tests.

## Local verification

- 1,265 extension tests and 99 side-panel tests passed. All 15 type-check tasks and all 15 lint tasks passed. Lint still reports warnings.
- The production build completed with frozen dependencies in an isolated workspace. All 20 package versions match the manifest. The manifest is byte-identical to the previous 0.0.43 archive.
- Extracted all 340 ZIP entries and compared every file to the production build. Run `node scripts/test-wallet-switch.mjs dist` or supply the extracted directory to repeat the 68 offline worker checks. They simulate Chrome and Vault without signing or network access.
- Mounted the production UI with synthetic wallets. Tested account changes, token balances, missing-account recovery, stale replies, Send preview and cancellation, empty and funded Swap screens, approval rejection and failure recovery. Checked 29 Receive cases, including disabled watch-only actions. No real approvals, signatures or broadcasts were requested by QA.
- Synthetic JupiterZ replay matched eight expected serialized payloads across both Solana providers and rejected four malformed or modified responses. Six route recognition controls passed. These checks do not establish live Jupiter execution or physical screen count.

## Before publishing

Use a test device. No transfer or signature is needed for the wallet-switch checks.

1. In Pioneer, reopen the side panel and confirm version **0.0.43**. Refresh previously open app tabs so they pick up the injected providers. On a fresh supported wallet check Ethereum, Solana and Bitcoin, and verify that firmware-gated chains stay unavailable. Try all five chart views, reopen the panel and check the saved choice.
2. With device A connected, open Receive. Disconnect A. Confirm its QR closes, saved balances say **Watch only**, and the display button is disabled.
3. Attach device B while locked. Confirm A is absent. Unlock B privately in Vault. Choose **Load wallet** if needed. Confirm the dashboard, selected account and Receive all agree with B.
4. Choose **Settings → Use active Vault wallet**. Check that pairing and preferences survive. Confirm that neither Home nor asset details shows a device verification button. Open **Receive** for Ethereum account zero and use **Show on KeepKey** to compare the complete address against the device. Close Receive and confirm the button disappears. Repeat with a supported non-EVM account. Stop if any address differs.
5. Switch with a review open before accepting it. Confirm the old request cannot be approved and no previous QR returns on reopening the panel. Test a same-device wallet change with the tester entering any passphrase privately.
6. Check a supported JupiterZ preview and an expanded route separately. The earlier live Uniswap error `-2004` and long device reviews are still unresolved. A site error can follow submission. Verify transaction status before retrying. See the [firmware coverage handoff](firmware-solana-uniswap-coverage-20261215.md).

7. On a disposable wallet, inspect a mainnet USDT approval for Permit2. On 7.14.2 check the compatibility message. On a supported firmware candidate choose **Unlimited**, change gas fees and verify the second card still says **Unlimited**. Reject it and confirm no signature is requested. Check both on-device prompts and cancellation separately on approved test hardware.

Physical acceptance for this build and combined remote CI remain open. Keep the candidate unpublished pending those results.
