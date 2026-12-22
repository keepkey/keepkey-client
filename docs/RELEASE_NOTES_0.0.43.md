# KeepKey Client 0.0.43

Chrome release candidate · 22 December 2026 · changes since v0.0.42

## Portfolio and Receive

- Fresh wallets show supported networks even when empty, starting with Ethereum, Solana and Bitcoin. A dash means the balance or price is unavailable. **Manage chains** saves which networks appear without deleting custom RPC settings or changing your total balance. Networks that require newer firmware show the required version.
- Home opens with a 3D KeepKey. Point to or focus an asset to preview its network logo. Use the view picker to switch to **Sandwich**, **Donut**, **Constellation** or **Square grid**. Chrome remembers your choice locally.
- The model follows the pointer in the panel and on supported pages in the active tab. The page sends only temporary tilt angles to the panel. Reduced motion disables this effect. The address preview stays still.
- Home combines accounts. The asset page, Copy, Receive and Send use the selected account and asset. You can switch assets from Receive even when the current account is unavailable.
- If Desktop hasn't cached your Solana address, **Receive** now loads it from the connected, unlocked KeepKey. If the device was locked or disconnected, unlock it in Desktop and choose **Try again**. **Show on KeepKey** remains a separate action.

## Switching wallets

KeepKey Client follows the hardware wallet connected to KeepKey Vault. A watch-only portfolio selected in Vault does not change the signing device.

- Switching devices clears the previous account, selected asset, balances, receive QR and pending approvals. A late response from the previous wallet cannot restore the old selection. Open sites may need to reconnect.
- If the wallet still looks wrong, unlock the intended KeepKey in Vault and choose **Settings → Use active Vault wallet**. This refreshes the accounts while keeping your pairing, settings and history. If Vault cannot confirm the active device, the previous wallet stays closed.
- After disconnecting, saved balances may remain visible under **Watch only**. Device verification becomes available again after reconnecting.
- Open **Receive** for the asset you want to verify. For supported addresses, choose **Show on KeepKey** and compare the full address in the preview with the screen on the physical device. The preview shows what to expect. Only the device can confirm what it displays. If the addresses differ, stop and check which wallet is connected.
- **Clear Storage** removes the extension’s wallet data, local pairing key, history and custom networks. It keeps privacy preferences and the installation identifier. **Force Reset App** only restarts the extension.

## In-app swaps

- If a Solana, Tron or TON address was not loaded because the KeepKey was locked, requesting a quote now reads it from the unlocked device.
- Swapping ETH on Ethereum now checks the source account’s balance before quoting and checks it again at confirmation. **Max** leaves an estimated reserve for gas. A manual amount must also leave room for gas.
- KeepKey Desktop 1.7.8 can reduce a native EVM deposit when the balance does not cover the amount plus gas. For native ETH on Ethereum, including ETH → SOL through NEAR Intents, the extension now starts the swap only when the live balance covers the exact amount plus twice Desktop’s expected gas and no other transaction is pending. No Desktop update is needed. Native deposit routes from other EVM chains stay blocked until Desktop can guarantee the full deposit.
- If Desktop reports that ETH was insufficient before signing, the extension explains why the attempt stopped. If submission is uncertain, check **Swap → Swap history** before starting another swap.
- **Check status** refreshes a pending swap without submitting it again. For a pending ETH → SOL swap through NEAR Intents, the extension also checks the Ethereum transaction and receipt. If it confirms a smaller deposit, it shows the actual amount sent. **Quoted** shows the estimate. **Received** shows the amount Desktop recorded when the swap completed.

## Approvals and Solana

- **ERC-20 spending limits** appear in the Chrome panel for direct unlimited approvals that Vault verifies. Choose **Unlimited** to keep the app’s original request on compatible firmware, or enter a token amount with **Set a limit**. Changing gas fees alone keeps the requested amount. Review the token, spender and final amount again after any change.
- Firmware 7.14.2 cannot display the unlimited Ethereum USDT approval requested by Uniswap Permit2. When the client detects this version it explains the limitation before signing. A finite amount is optional and may require another approval later. The client never substitutes a different amount or retries a refused signature.
- Requests queued for the previous wallet expire when the wallet changes. EVM signing checks the selected account and derivation path. A missing account cannot silently fall back to account zero.
- Closing a failed review removes the card and retains known transaction IDs in history. A declined request and a transaction awaiting confirmation have separate explanations.
- Recognized JupiterZ SOL ↔ USDC orders show order details and expiry. Website transactions keep the original message and other signers’ slots. Unrecognized routes retain expanded review. If a site submits the signed transaction, its final status may only be available on that site.
- On firmware 7.14.2, most Jupiter swaps started from websites cannot be signed. The extension explains this before anything is sent to the device.
- Eligible wallet-built Solana transfers and deposits use two-step review when Vault and firmware support it. Website swaps do not use the transfer flow.

## Compatibility and limits

The active-device and cached-account routes are present in the Vault 1.7.6 and 1.7.7 sources reviewed for this build. The manual switch requires Vault to report a ready device. Background checks use cached addresses and do not initiate an unlock. A cold Vault cache may require **Load wallet**. A dynamically loaded account such as Solana may need to be selected again after a cold start.

There are no new Chrome permissions. Firefox remains unavailable because it lacks the approval interface.

See the [release review and test checklist](handoffs/bex-0.0.43-release-review.md) for testing status and known gaps.
