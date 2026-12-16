# BEX 0.0.43 release review

Prepared on local `develop` for Chrome, based on `v0.0.42` (`e8f9eb5`). Remote `develop` was `600d77b` at review. The previous unpacked QA build was `0.0.42.4`. No release tag, remote merge or store submission was made.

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

## Local verification

- 1,131 extension tests and 19 side-panel tests passed. All 15 type-check tasks and all 15 lint tasks passed. Lint still reports warnings.
- The production build completed. All 20 package versions match the manifest. The only manifest difference from the previous QA build is the version.
- Extracted all 340 ZIP entries and compared every file to the in-place build. Run `node scripts/test-wallet-switch.mjs dist` or supply the extracted directory to repeat the 50 offline worker checks. They simulate Chrome and Vault without signing or network access.
- Synthetic JupiterZ replay matched eight expected serialized payloads across both Solana providers and rejected four malformed or modified responses. Six route recognition controls passed. These checks do not establish live Jupiter execution or physical screen count.

## Before publishing

Use a test device. No transfer or signature is needed for the wallet-switch checks.

1. In Pioneer, reload the unpacked extension, reopen the side panel and confirm version **0.0.43**. Refresh previously open app tabs so they pick up the injected providers.
2. With device A connected, open Receive. Disconnect A. Confirm its QR closes, saved balances say **Watch only**, and the display button is disabled.
3. Attach device B while locked. Confirm A is absent. Unlock B privately in Vault. Choose **Load wallet** if needed. Confirm the dashboard, selected account and Receive all agree with B.
4. Choose **Settings → Use active Vault wallet**. Check that pairing and preferences survive. Compare the complete Ethereum account-zero address on **Show on KeepKey** against the device. Repeat with a supported non-EVM account. Stop if any address differs.
5. Switch with a review open before accepting it. Confirm the old request cannot be approved and no previous QR returns on reopening the panel. Test a same-device wallet change with the tester entering any passphrase privately.
6. Check a supported JupiterZ preview and an expanded route separately. The earlier live Uniswap error `-2004` and long device reviews are still unresolved. A site error can follow submission. Verify transaction status before retrying. See the [firmware coverage handoff](firmware-solana-uniswap-coverage-20261215.md).

Physical acceptance for this build and combined remote CI remain open. Keep the candidate unpublished pending those results.
