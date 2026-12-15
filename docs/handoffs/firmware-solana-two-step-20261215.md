# Firmware handoff for Solana two-step signing

**15 December 2026 · Local implementation · Pending ARM build and device QA**

**Start with the ARM build.** Review the two signed commits below together, confirm the protocol assignments against the target branch, and report the image size, RAM and stack headroom before testing the physical review flow. No device image has been qualified for release.

The device reviews a transaction, lets Desktop refresh its recent blockhash, then asks for final physical confirmation. The initial review still uses the existing screens. Reducing swaps to one or two screens is a separate UX goal. This exchange cannot extend a market maker’s quote or resolve a reported Jupiter error after a swap settled.

## Source and ownership

Both repositories have local branch `feat/solana-two-step` under the Vault checkout. These commits have not been pushed. The firmware branch starts at the Desktop 1.7.7 pin. Check for conflicts with newer firmware work before merging.

| Repository under Vault | Required base | Signed feature tip |
| --- | --- | --- |
| `modules/device-protocol` | `bd3409106554e04eedc7b525d547a211a987ff3c` | `d634601b55feb04c41eaf87e883e73b7ab92ac55` |
| `modules/keepkey-firmware` | `296aa1e2c8a84078a70361b3c59bbfff5ecb9d5e` | `c233d1a585188dd7d607d3d52374cbe0b7f92281` |

Firmware pins the same protocol at `deps/device-protocol`. The companion commits are hdwallet `ab43d6fc`, Vault `ccc275dcd` and browser extension `d08c7ae`. See the [paired-client test plan](vault-solana-swap-review.md#test-the-bex-integration). Use a clean checkout with the matching submodules for integration. Rebuild hdwallet and the generated bindings before testing Desktop.

### Import the two bundled commits

The optional ZIP includes two incremental Git bundles. Use a disposable firmware checkout at the base above with its base submodules already initialized. Set `HANDOFF` to the absolute path of the extracted `solana-two-step` folder. Run from the firmware root. This leaves the two checkouts at detached commits. If the feature branches are already available locally, just verify the commit IDs and gitlink.

```sh
set -e
(cd "$HANDOFF" && shasum -a 256 -c SHA256SUMS)
ref=refs/heads/feat/solana-two-step
git -C deps/device-protocol bundle verify "$HANDOFF/device-protocol.bundle"
git bundle verify "$HANDOFF/keepkey-firmware.bundle"
git -C deps/device-protocol fetch --no-tags "$HANDOFF/device-protocol.bundle" "$ref"
git -C deps/device-protocol switch --detach FETCH_HEAD
git fetch --no-tags --no-recurse-submodules "$HANDOFF/keepkey-firmware.bundle" "$ref"
git switch --detach FETCH_HEAD
test "$(git rev-parse HEAD)" = c233d1a585188dd7d607d3d52374cbe0b7f92281
test "$(git -C deps/device-protocol rev-parse HEAD)" = d634601b55feb04c41eaf87e883e73b7ab92ac55
test "$(git rev-parse HEAD:deps/device-protocol)" = "$(git -C deps/device-protocol rev-parse HEAD)"
git diff --check HEAD^ HEAD
git -C deps/device-protocol diff --check HEAD^ HEAD
```

Verify each commit with `git verify-commit HEAD` in its repository using the trusted maintainer key. For publication, make the protocol commit available first so firmware and Vault can resolve the gitlinks in clean CI clones.

## Contract to preserve

Only a device advertising `CAPABILITY_SOLANA_TWO_STEP_SIGNING` (36) participates. Check the IDs in `messages.proto` and the field layouts in `messages-solana.proto`. Keep existing `SolanaSignTx` (752) and reserved field 8 unchanged. Bitcoin-only builds must omit the capability.

| Wire message | Required behavior |
| --- | --- |
| **758** `SolanaReviewStart` | Accept the nested `SolanaSignTx` with bare message bytes and a 32-byte genesis hash. Derive and check the signer, verify the transaction and present its review. Start must never return a signature. |
| **759** `SolanaRefreshRequest` | Return one random 32-byte challenge. Show “Refreshing Solana”. The 30-second device deadline begins here and includes the final hold. Retain only volatile review state. |
| **760** `SolanaReviewFinish` | Consume the challenge once. Reparse the message, reverify evidence and compare the commitment. The recent blockhash must be different and nonzero. Ask “Sign reviewed Solana transaction?” and require physical confirmation. |
| **753** `SolanaSignedTx` | After confirmation, check the deadline, rederive the signing key and recheck the commitment. Sign the exact refreshed message once. Clear pending state on success and failure. |

- **Eligibility.** Legacy or v0, at most 1,167 message bytes, one required signer at static key zero, three or four hardened path elements starting with `m/44'/501'`. Desktop requires one empty signature slot. Require a fully verified native review or applicable root-certified evidence. Resolve every lookup-table account with certified evidence, at most eight on this pin. Reject opaque signing, runtime-only schemas, host-only lookups, durable nonces, v1 and co-signing.
- **Byte comparison.** Derive the blockhash offset on the device. Only those 32 message bytes may change. A fresh transaction-bound lookup proof signature may differ after verification. Keep the path, signer, genesis hash, instruction bytes, account order and privileges, schema, certificate and lookup identities fixed. The genesis hash binds the two requests together. Desktop checks the actual cluster and blockhash validity.
- **Transport.** hdwallet checks live features before Start, holds the transport lock across both phases and limits the host refresh to 15 seconds. Even a `GetFeatures` poll during the challenge invalidates it. On refusal, timeout or mismatch, stop. Never retry with the old command or blind signing.
- **Desktop scope.** Native SOL sends, matching non-MAX native swap deposits and certified Relay deposits with matching quote instructions are eligible. Desktop rechecks the session, quote, fee, simulated effects and validity, then verifies the returned signature over the final bytes. Site-created Uniswap and Jupiter orders stay on the original-message path. No browser parameter grants refresh permission.

## Firmware review priorities

1. In `lib/firmware/solana_review.c`, check the commitment across host and ARM builds. It hashes the decoded fixed-field nanopb object using domain `KeepKeySolanaReview/1`. Verify zero initialization, field presence, lengths, padding and lookup proof masking with production packing. The native test build used unpacked structs. Confirm the temporary state size on ARM and that no derived private key survives the review.
2. In `lib/firmware/fsm_msg_solana.h`, trace `solana_sign_request` through all three command paths. Confirm Start cannot reach signing, Finish cannot skip evidence checks, and the signing key and digest are rechecked after the blocking button wait.
3. Review `lib/firmware/fsm.c`, `messagemap.def`, `fsm_msg_common.h`, `home_sm.c` and `lib/board/{confirm_sm,messages,usb}.c`. Exercise cancellation, lock, USB reconfiguration and timeout during a hold. Check that shared confirmation cleanup preserves ordinary signing and Bitcoin-only behavior.

## Reproduce verification

**Passed locally.** 74 selected native tests in four suites. The Bitcoin-only firmware and board libraries compiled. No ARM image, physical signature, emulator approval or network broadcast was used.

**ARM build still required.** Docker did not respond and the local bare-metal compiler lacked C library headers. From a clean checkout with all submodules populated, use the repository’s pinned image via `./scripts/build/docker/device/release.sh`. The debug entry point is `./scripts/build/docker/device/debug.sh`. Save the release outputs from `bin/` before running another build. Compare flash, static RAM, worst-case stack and linker limits against the base built with the same toolchain. Check both full and Bitcoin-only release configurations.

The following reproduces the selected native test run on macOS arm64 with the same local tool paths. The host configuration builds the unit target only.

```sh
export PATH="$HOME/nanopb-0.3.9.4/generator:/opt/homebrew/opt/python@3.10/libexec/bin:/opt/homebrew/opt/protobuf@21/bin:$PATH"
export PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION=python PYTHONDONTWRITEBYTECODE=1
cmake -S . -B build -G Ninja -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  -DCMAKE_BUILD_TYPE=Debug -DKK_EMULATOR=ON -DKK_DEBUG_LINK=ON \
  -DNANOPB_DIR="$HOME/nanopb-0.3.9.4" -DCMAKE_EXE_LINKER_FLAGS= \
  -DCMAKE_C_FLAGS="-DPB_NO_PACKED_STRUCTS=1" \
  -DCMAKE_CXX_FLAGS="-std=c++14 -DPB_NO_PACKED_STRUCTS=1"
cmake --build build -j 8 --target firmware-unit
(cd build && ./bin/firmware-unit --gtest_filter='SolanaReview.*:Fsm.SolanaReview*:Fsm.FeaturesReportExactlyTheStagedCapabilities:USBCallbacks.*:Solana.Parse*:Solana.Versioned*:Solana.PriorityFee*:Solana.Malformed*:Solana.Schema*:Solana.RealJupiter*:Solana.HostLookup*:Solana.HostResolved*:Solana.RealPyusd*:Solana.CertifiedSchema*:Solana.CertifiedRealPump*:Solana.IntentReview*:Solana.CertifiedLookupNeverSuppliesTheProgramId:Solana.CertifiedLookupProofStillResolvesADisplayedAccount')
```

## Physical acceptance checklist

Use synthetic, non-broadcast fixtures and a dedicated test account. A human must inspect the actual display and operate the device. Keep credentials, challenges, addresses, raw transactions and signatures out of the handoff logs.

| Test | Pass condition |
| --- | --- |
| Legacy and v0 SOL transfer, then certified Relay with and without lookups | Start shows the existing review and yields only a challenge. After a valid refresh and deliberate hold, one signature verifies against the final message and fails against the initial message. |
| Cancel on each page, during refresh and during the hold | Zero signatures. The pending review is cleared. A replay fails and a fresh independent review can start. |
| Wrong challenge, malformed Finish, replay, unchanged or zero blockhash, altered destination, fee, path, lookup key, certificate or proof | No signature or automatic downgrade. Repeating Finish with corrected inputs cannot revive a consumed challenge. |
| Lock, unplug and reconnect, USB reset, competing command or feature poll between phases | The old challenge cannot resume. Verify the device and Desktop recover without a stale prompt. |
| Have the host exceed 15 seconds, then separately cross 30 seconds while holding the button | Host cancellation is drained. Device expiry prevents signing even when the hold began before expiry. |
| Older Desktop with new firmware, newer Desktop with old firmware, Bitcoin-only build, external dApp | Existing routes remain compatible. No 758 request without live capability 36. No refresh of a dApp-supplied message. |

Return the tested commit IDs, device model, ARM build and memory results, page and hold counts per fixture, review and refresh timings, and pass or fail for every row. Report missing proof coverage or screen overflow explicitly. Keep release pending until the ARM build and hardware results have been reviewed.
