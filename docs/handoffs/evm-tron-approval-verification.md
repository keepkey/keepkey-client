# EVM and Tron approval verification

Verified December 3, 2026 for the Chrome extension. The affected public release is v0.0.41 at `596222b78f0b`. The fix was developed against `6dca50e8b112`.

**First fixed public release:** pending. The tested develop build still has package version 0.0.41. The release handoff targets 0.0.42. Confirm that the published extension contains the fix before reporting a fixed release number.

## EVM

Both `eth_sendTransaction` and `eth_signTransaction` normalize the sender, calldata and fee fields before preflight. A fee change requires a fresh review. The extension checks the approved fields and account before contacting the signing endpoint. When the approval contains a ClearSign report, both methods require its fingerprint in the signing response. They also recover the signer and check the unsigned transaction hash before returning or broadcasting the signed bytes.

The integration runs invoked the extension background handler with an automated extension approval, the production ClearSign and SDK transports, and a real Vault REST server. The live run used the running Desktop and its connected signer. The isolated run used Vault's REST test harness with temporary storage and firmware running on blank emulator flash. Neither run submitted a transaction to an RPC for broadcast.

| Compared field | Running Desktop | Isolated REST server |
| --- | --- | --- |
| Vault and firmware | Vault 1.7.5, firmware 7.14.2 | Vault 1.7.5 at `3e9c150227a0`, emulator firmware 7.17.0 |
| Extension method and SDK | eth_signTransaction, keepkey-vault-sdk 3.0.1 | Same |
| Signer and destination | Same account, recovered from the signature | Same fixture account, recovered from the signature |
| Chain | Sepolia, 11155111 | Ethereum, 1 |
| Value | 0 wei | 17 wei |
| Calldata | input alias `0x` | input alias `0x` |
| Nonce, gas limit, gas price | 7, 25,000, 2 gwei | 7, 25,000, 2 gwei |
| Fee model | Legacy | Legacy |

The dApp request, stored approval, ClearSign request, signing POST and decoded signed transaction agreed in both runs. The isolated run additionally checked the derivation path and transaction fields received by the firmware adapter. The live preflight and final fingerprint were `b6800abe40984160349ca5c19118c118e7c0451a32c771a74ed66e0b4d03f779`. Handler regression tests cover nonempty input-only calldata on both methods and a new review after changing EIP-1559 fees.

## Tron

Both `tron_sign` and `signTransaction` decode the signed protobuf and verify any supplied JSON mirror and transaction ID before approval. Regression tests compare the decoded transfer with the rendered approval and captured Vault request. They also cover multiple contracts, truncated input, an incorrect owner, TRC-20 amounts outside JavaScript's safe integer range, and native TRX attached to a generic contract call.
