# Vault handoff for Solana two-step signing on alpha

**15 December 2026 · Physical device checks**

Vault QA detected the flashed alpha as eligible for two-step signing. Vault 1.7.7 Release Test returned HTTP 404 on the same route. Ship the paired-client API and matching wallet bindings together. The live checks below stopped before any signing command or transaction submission.

## What was tested

| Component | Observation |
| --- | --- |
| Physical KeepKey | K1-14AM over WebUSB. The device reported firmware 7.17.0, revision [`c323d57a`](https://github.com/BitHighlander/keepkey-firmware/commit/c323d57a334cabea694bc917531bc9202f715ea2), normal boot and capability 36. |
| Alpha protocol | The [firmware gitlink](https://github.com/BitHighlander/keepkey-firmware/tree/c323d57a334cabea694bc917531bc9202f715ea2/deps) pins [`18799a84`](https://github.com/keepkey/device-protocol/tree/18799a844da4ca234fabc97cfb860d22c511ffee). Its `messages-solana.proto` matches the QA protocol file byte for byte. In [`messages.proto`](https://github.com/keepkey/device-protocol/blob/18799a844da4ca234fabc97cfb860d22c511ffee/messages.proto), 36 means two-step signing and 758, 759 and 760 mean Start, RefreshRequest and Finish. |
| Local Vault QA | A physical-device development build of 1.7.7 from `ccc275dcd` with hdwallet `ab43d6fc` and protocol `d634601`. This branch pins firmware `c233d1a58`. The tested device actually ran the newer alpha revision above. |
| BEX | Pioneer was verified with 0.0.42 before switching apps. The QA copy from `d08c7ae` is staged in `dist/` as 0.0.42.1. The previous build is backed up in `dist-zip/backup-pre-two-step-0.0.42-34a6738b/`. |
| Offline regressions | Re-ran 98 BEX tests and 59 Vault tests. All passed. These use synthetic fixtures and mocked boundaries. |

## Live results

1. The local 1.7.7 Release Test app detected the physical device. Its authenticated `GET /solana/two-step` returned 404. Version 1.7.7 by itself cannot distinguish these builds.
2. After switching apps, the QA route returned 401 without authorization. The QA app rejected the previous agent pairing. Pairing the same agent identity in the QA app restored access. The extension pairs separately.
3. With the device ready, `POST /system/info/get-features` returned capability 36. Authenticated `GET /solana/two-step` returned version 1, `available: true`, capability 36 and Solana mainnet. Check the actual availability flag because the response includes the capability number even when unavailable.
4. Authenticated `POST /solana/two-step/prepare` with an empty object returned HTTP 400. No valid payment data was supplied and no signature was requested.
5. The Desktop MCP server answered after the switch. Its initial browser list was empty. Check the active browser build and pairing independently of the device readiness flag.

## Next checks for Vault QA

- Use one Desktop process on port 1646. In Pioneer, reload the unpacked client and open its side panel. If necessary, choose **Retry Connection**, approve **KeepKey Browser Extension** in Vault QA and enable **Settings → Agent Mode → Enable MCP**. Verify the returned browser ID and version again after every reconnect.
- With a dedicated test account, start a native SOL send without a memo to a distinct test recipient. Stop at **Sign in two steps** and cancel in BEX. On a separate attempt decline the Vault review. Verify that neither action enters device signing. Never record account IDs, transaction bytes or credentials in the handoff.
- Follow the [hardware acceptance checklist](firmware-solana-two-step-20261215.md#physical-acceptance-checklist) for review, refresh and cancellation. Keep device polling out of the interval between Start and Finish. [Alpha review code](https://github.com/BitHighlander/keepkey-firmware/blob/c323d57a334cabea694bc917531bc9202f715ea2/lib/firmware/solana_review.c) adds interruption checks, explicit v1 rejection and a lookup-account limit.
- **Normal BEX Send and Vault Swap can broadcast on mainnet after a hold.** Test a full confirmation only in a separately instrumented run that prevents submission. Verify the first response contains only a challenge and the final signature verifies only for the refreshed message. Then test a certified route and quote expiration separately.
- Before a Vault release, reconcile the protocol and firmware pins with alpha. Keep dApp-provided orders on the exact-message path and confirm the normal signing routes still work. The [paired-client API and verification plan](vault-solana-swap-review.md#paired-client-api) covers the expected fallback and retry behavior.
