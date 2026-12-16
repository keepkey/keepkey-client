# KeepKey Client 0.0.43

Chrome release candidate · 16 December 2026 · changes since v0.0.42

## Switching wallets

KeepKey Client follows the hardware wallet connected to KeepKey Vault. A watch-only portfolio selected in Vault does not change the signing device.

- Switching devices clears the previous account, selected asset, balances, receive QR and pending approvals. A late response from the previous wallet cannot restore the old selection. Open sites may need to reconnect.
- If the wallet still looks wrong, unlock the intended KeepKey in Vault and choose **Settings → Use active Vault wallet**. This refreshes the accounts while keeping your pairing, settings and history. If Vault cannot confirm the active device, the previous wallet stays closed.
- After disconnecting, saved balances may remain visible under **Watch only**. Device verification becomes available again after reconnecting.
- Use **Show on KeepKey** from the account header or Receive. Compare the full address on the device. If the addresses differ, stop and check which wallet is connected.
- **Clear Storage** removes the extension’s wallet data, local pairing key, history and custom networks. It keeps privacy preferences and the installation identifier. **Force Reset App** only restarts the extension.

## Approvals and Solana

- Requests queued for the previous wallet expire when the wallet changes. EVM signing checks the selected account and derivation path. A missing account cannot silently fall back to account zero.
- Closing a failed review removes the card and retains known transaction IDs in history. A declined request and a transaction awaiting confirmation have separate explanations.
- Recognized JupiterZ SOL ↔ USDC orders show order details and expiry. Website transactions keep the original message and other signers’ slots. Unrecognized routes retain expanded review. If a site submits the signed transaction, its final status may only be available on that site.
- Eligible wallet-built Solana transfers and deposits use two-step review when Vault and firmware support it. Website swaps do not use the transfer flow.

## Compatibility and limits

The active-device and cached-account routes are present in the Vault 1.7.6 and 1.7.7 sources reviewed for this build. The manual switch requires Vault to report a ready device. Background checks use cached addresses and do not initiate an unlock. A cold Vault cache may require **Load wallet**. A dynamically loaded account such as Solana may need to be selected again after a cold start.

There are no new Chrome permissions. Firefox remains unavailable because it lacks the approval interface.

See the [release review and test checklist](handoffs/bex-0.0.43-release-review.md) for testing status and known gaps.
