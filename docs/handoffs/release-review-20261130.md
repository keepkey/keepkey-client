# Release review → merge or close every open PR (vault + client), 2026-11-30

**For:** the agents (and sktbrd) landing the next KeepKey Desktop release and the next
extension release (0.0.42).
**Goal:** when this is done, `keepkey/keepkey-vault` and `keepkey/keepkey-client` have **no
open PRs**: each one is merged, or it is closed with a comment that links this doc.
**Supersedes:** nothing. The Hive-over-gateway detail stays in
`keepkey-stack/projects/keepkey-client/docs/handoffs/vault-hive-via-gateway-20261129.md` (§0 is current).

## What was reviewed (heads)

| Repo | Base | PRs (head) |
|---|---|---|
| keepkey-vault | develop `bbce03a1e` | #749 `8351290e` · #750 `7dd7bc82` · #751 `958a313d` · #752 `6f094071` · #753 `985c86f3` · #754 `82f49163` · #755 `a87395a7` · #760 `8191ebd0` · #763 `6a40383e` · #769 `828829db` · #770 `ab07baa4` · #771 `c708b08a` · #772 `7c4b9c35` |
| keepkey-client | develop `7702933` | #171–#174 (dependabot) · #179 `596222b` · #180 `7b97173` · #181 `4eb8b6f` · #182 `3ee0d0d` · #183 `03a4c6b` · #184 `2d8a6fa` |
| keepkey-firmware (fork) | develop | `rehearsal/7.17.0-rc10` `f443f1356` (+ `-hive-spike`) |
| keepkey-gateway (fork) | master `fd12513` | #30 merged · #37 open |

The owner's 2026-11-29 reviews of vault #749–#763 still apply: none of those PRs has a commit
after its review. The findings repeated below are the ones still open. Each PR's own review
has the full text.

**Any push changes the head. Before acting on a line number, re-check it at the new head.**

---

## 1. Verdicts

### keepkey-client → release 0.0.42

| PR | Verdict | Action |
|---|---|---|
| #179 sync 0.0.41 → develop | **MERGE first** | Version fields only, CI green. Do it before anything else, so develop = master + work. |
| #171 postcss 8.5.32 | **MERGE** | patch, CI green |
| #173 fflate 0.8.3 | **MERGE** | patch, CI green |
| #174 cross-env 10 | **CLOSE** | cross-env 10 needs Node ≥20 (`engines` in its lock entry); the repo pins Node 18.19.1 (`.nvmrc`). CI passed only because nothing in CI runs the cross-env scripts. Reopen after a Node 20 bump. |
| #172 typescript 7 | **CLOSE** | build, eslint and vitest all fail. TS 7 is the native rewrite; the toolchain isn't ready. |
| #180 approval cards | **MERGE AFTER FIXES** | §2.1 |
| #181 Hive fixes (KEEPKEY-191) | **MERGE AFTER FIXES** | §2.2 (includes a gate bug that is already on develop and shipped in 0.0.41) |
| #182 asset-first side panel | **MERGE** | Low items only (§2.3); can be follow-ups |
| #183 ghost approvals (KEEPKEY-192) | **MERGE AFTER FIXES** | §2.4 |
| #184 browser posting key | **NOT IN 0.0.42 → close** | Needs vault #754 released. Its main flow ("Enable long posts" = dedicate) can't work on any firmware until KEEPKEY-195 is fixed. Has its own Medium fixes (§2.5). Close with a link here; reopen restacked once #754 and the firmware are ready. |

### keepkey-vault → next Desktop release

| PR | Verdict | Action |
|---|---|---|
| #770 signing dialog scroll | **MERGE** | layout only, correct |
| #771 dialog clipping (on #770) | **MERGE after #770** | layout only, correct |
| #772 full values on confirm screens | **MERGE** | Correct: removes the last shortened values from signing/staking. The Windows CI failure was a transient download error (`HTTPError 618 jwt:expired` fetching electron); re-run it. |
| #769 Hive flow B (takes over #749) | **MERGE AFTER FIXES** | §3.1 |
| #749 self-serve Hive account | **CLOSE: superseded by #769** | #769 contains both of #749's commits plus the review fixes. |
| #760 max send (sktbrd) | **MERGE AFTER FIXES** | Rebase on develop. Merged as is, it produces a **SyntaxError** (duplicate `const nanoTon` in `txbuilder/index.ts` `case 'ton'`) that stops the txbuilder loading for every chain. Use one TON reserve source and add a test tying `ton.ts` to `max-send.ts`. Apply the L1 data-fee buffer to Base/Optimism only (not Arbitrum). Make the "exactly what the KeepKey prints" label conditional. |
| #763 tx-watch backoff (louzoshi) | **MERGE AFTER FIXES** | Reset the backoff only on a *forced* success. Clamp outage credit to `max(started, w.added)`. Give `poke()` the backoff. If the author doesn't respond before the release cut, close it. |
| #750 signing mirror | **MERGE AFTER FIXES + restack** | **High:** `DeviceSketchPanel` draws the OLED with `short(account)`; hard rule: never shorten an address shown as the device screen. Build the Hive mirror from the serialized values, or drop the "exact" claim. Rebase onto #770/#771, which already took its layout. |
| #751 chain logos | **MERGE after restack** | Fix two stale comments in `shared/chainLogos.ts`. |
| #752 swap preflight picker | **MERGE after restack** | No findings. |
| #755 pairing preflight | **MERGE AFTER FIXES + restack** | Classify the pairing warnings from `request.origin` (what Desktop saw), not the app-supplied `request.url`, and warn when they differ. Keep develop's observed-origin row and `/auth/pair` audit log (`ee3aa9da7`). Add `origin` to the test fixture. |
| #753 Magi Hive/HBD swaps | **NOT IN THIS RELEASE → close** | Several blockers (§3.2). Hive-out also needs a 7.17 firmware release with HiveSignOperations. |
| #754 browser posting key routes | **NOT IN THIS RELEASE → close** | Only consumer is client #184, which is also out. Has open Medium findings (§3.3). Contains #753. |

**The sktbrd stack (#750–#755) is 111 commits behind develop and sits on #749.** Since #749 is
being closed, restack the UI PRs onto develop, after #769 and #770/#771. Leave #753/#754 out of
the stack:

```
develop → #770 → #771 → #772 → #769 → #751 → #752 → #750 → #755
```

(#751/#752 have no findings, so they go first. #750 then rebases onto #770's layout.)

### keepkey-gateway / firmware (not PRs on vault or client, but they block items above)

| Item | Action |
|---|---|
| gateway #37 (dotted account names) | **MERGE + deploy.** Without it, #769's "bring your account" fails for names with dots. The gateway rejects them with 400 and Desktop shows "Couldn't reach the Hive network". |
| firmware `rehearsal/7.17.0-rc10-hive-spike` | **Delete.** Superseded by rc10. It keeps `static HiveParsedTx parsed`, the build that failed the SRAM link gate. |
| firmware `release/717-hive-operations` | **Open a PR to fork develop** (none exists). It's merged into rc10 but has never gone through the review gate. |
| firmware RC10 | CI is green on `f443f1356` (run 46345186371, artifact `firmware-v7.17.0-f443f13-full`), but there is **no RC10 tag or draft release**. The newest is RC6, which has no Hive ops or message signing. Cut it per the firmware SOP. |
| KEEPKEY-195 | **Not fixed in rc10.** `HiveSignAccountUpdate` still ignores all `new_*_key` fields and installs the device's own keys (`fsm_msg_hive.h:381-433`, `hive.c:1123-1165`). This blocks #184/#754 "dedicate". |

---

## 2. Client fix lists (sktbrd; fix at the lowest PR that introduces it, then rebase up)

All line numbers are at the heads above. CI on #180–#183 is green apart from
`request-copilot-review`, a config issue to ignore.

### 2.1 #180 (approval cards)

- **High: recipient/contract address shortened.** `pages/side-panel/src/approval/evm/txTypes/legacy.tsx:69,72` renders `shortAddresses(to)`; the full address is only a hover `title`. This is the Details view for every `eth_sendTransaction` / `eth_signTransaction` / `transfer`, and develop shows the full address. Vanity-address poisoning (same first/last 4 characters) reads the same. **Show the full `to`.** `KvRow` already wraps.
- **High: approval spender and token address shortened.** `ClearSignReportCard.tsx:176,179` (Permissions). The spender is exactly what approval phishing relies on. **Show both in full.**
- **Medium:** predicted balance changes lost their owner and asset id (`ClearSignReportCard.tsx:151`). "USDC −100 / USDC +100" can't be told apart, and a fake "USDC" token looks the same as the real one. Show the account (or "you") and the asset id on each row.
- Low: `ProjectInfoCard` shows only the hostname, so http and https look the same; `legacy.tsx` falls back to `'ETH'` on unknown chains.

### 2.2 #181 (Hive, KEEPKEY-191)

- **High (already on develop and in shipped 0.0.41): firmware gate too low.** `chrome-extension/src/background/firmware.ts:22` `REQUIRED_HIVE = 7.15.0` gates message signing and ops too. Released **7.16.0 has neither HiveSignMessage nor HiveSignOperations** (it registers only Tx, AccountCreate and AccountUpdate). The vault gates these routes at 7.17.0 *before* the card (`firmware-versions.ts:332-333`, `rest-api.ts:1828-1836`); the extension doesn't. **Fix:** add a 7.17.0 minimum for "Hive message signing" and "Hive operations", used at the gate calls in `hiveHandler.ts` (#181 `:653,:763`); keep 7.15.0 for transfers.
- **Medium: printable check is wider than the firmware's.** `packages/shared/lib/utils/hiveApproval.ts:508-512` `isPrintableText` accepts tab/LF/CR and any non-ASCII. rc10 accepts only 0x20–0x7e (`hive.c:859-864`) and fails with "Hive messages must be printable text" after the user approved. Use 0x20–0x7e. (Vault follow-up: `/hive/sign-message` checks only length.)
- **Medium: size check under-blocks.** `hiveApproval.ts:459` blocks only when the string bytes alone exceed 2048; a tx whose overhead pushes it over 2048 only warns, and the vault serializer and the firmware then refuse it. Block on the estimated total `bytes`.
- **Medium (already on develop, but it defeats #181's new grant): account name leaks without a grant.** `hiveHandler.ts:507,656,766` throw `This KeepKey controls @<name>, not @<username>` before any approval. Any page can call with `username:'x'` and read the name, which defeats `hive_requestAccount`. Return a generic "account mismatch" unless the origin holds the grant.
- **Medium (already on develop, made worse by #181): event id comes from the page.** `hiveHandler.ts:415` keeps the page's own `requestInfo.id` (a per-page counter starting at 1). Two tabs with the same id: approving one card resolves both waiters. The new `hive_requestAccount` has no device step, so a second site gets the grant without its card ever being shown. **Always assign `uuidv4()`**, as `ethereumHandler.ts:782` does. (Solana and Tron have the same pattern; follow-up.)
- Low: browser-key leftovers ship here though #184 is out. `hiveApproval.ts:463` text "or sign with the browser posting key", `HiveSignerChoice`, `clientSignable`, `HIVE_CLIENT_POSTING_OPS` (its comment points to a nonexistent `hiveTx.CLIENT_POSTING_OPS`). Remove them, or hide them until #184 lands.
- Low: `hiveApproval.ts:487` now blocks every non-text signBuffer while `hiveSignBuffer` still sends `is_text:false`. Make the two agree.

### 2.3 #182 (side panel), all Low, follow-ups OK

- `SuccessMoment.tsx:190` passes a `data:` logo to `AssetIcon`, whose `normalizeIconUrl` drops non-http(s) URLs, so the logo never renders on 5 networks.
- `groupAllocationByAsset` groups by uppercased symbol, so USDC and USDC.e (or a token called "ETH") merge into one segment.
- `Balances.tsx:162` dropped the `balances.find(b => b.caip === asset.caip)` fallback, so a native row with a mismatched `networkId` shows 0. Check the data shape before release.
- The lockfile was hand-edited. Regenerate it with `make install`.

### 2.4 #183 (ghost approvals, KEEPKEY-192)

- **High: the panel switches away from a request the user just approved.** `packages/shared/lib/utils/approvalEvents.ts:71` ("actionable wins") plus the new `status:'approved'` write (`methods.ts:161`). Example: Safe queues A1–A3, the user approves A3, and the panel jumps to A2's card while the device is asking to confirm A3. A2 can be approved mid-sign, and A3's `signature_complete` is dropped (`Transaction.tsx:135` filters by eventId). **Prefer an in-progress event over older actionable ones.**
- **Medium: signatures never reach a finished state in storage.** `personal_sign`/typed-data events are removed only by the panel on `signature_complete` (`Transaction.tsx:173`). With `approved` now persisted, a panel closed after Approve, an MCP `bex_approve`, or the swap above leaves "confirm on your KeepKey" up for 40 minutes. After a worker restart, `interruptedEventPatch` relabels the success as "may already have been sent". **Finish or remove the event in the background when the signing route returns.**
- **Medium: an approve after a revert warning fails only after the user signs.** `ethereumHandler.ts:870` fetches the ClearSign report for a partially finalized tx (no gas/fees). On Approve, `signTransaction` fills gas and fees, the device signs, and `assertMatchingClearSignReport` (`:1496`) throws "fingerprint changed". Either block Approve while `revertWarning` is set, or re-run finalize and the report before signing.
- Low: the dedupe key (`methods.ts:207`) uses `chain='ethereum'` for every EVM network, so identical params without `chainId` after a chain switch get the first chain's txid; add the chainId. Every open side panel archives superseded events (`SidePanel.tsx:311`), so two panels create duplicate history entries.
- Verified OK: the dedupe origin comes from Chrome (`siteFromSender`); params are hashed before handlers modify them; the in-flight entry is released in `finally`; reads are never deduplicated.

### 2.5 #184 (for when it comes back; not in 0.0.42)

The crypto and scope checked out: AES-256-GCM with a fresh key and IV per record, AAD binding
account and pubkey; signing allowed only for posting-tier ops of the linked account; golden
vectors for all six ops; the WIF never appears in logs, errors or storage. Fix before it returns:

- **CI:** vitest fails on Node 18 (`ReferenceError: crypto is not defined`, 10 tests: `hiveBrowserKey.ts:64`, `hiveKeys.ts:35`). The shipped extension isn't affected. Add a vitest setup `globalThis.crypto ??= (await import('node:crypto')).webcrypto`, or bump `.nvmrc` to 20 (Node 18 is EOL; also unblocks #174).
- **Medium M1: card and background disagree on the signer.** When the key isn't `ready`, the card records no `hiveSigner` (`approval/other/index.tsx:93-104`), but the background picks `client` whenever a key is stored and the mode is `client` (`hiveSignerRouting.ts:47`). The user approves what reads as a KeepKey signature and gets a decrypt prompt and a browser-key signature. Always write the pick on approve, and have the background treat no pick as KeepKey.
- **Medium M2: reads reset the 15-minute idle lock.** `status()` calls `touch()` (`hiveBrowserKey.ts:140`), and it runs on every dApp Hive request and every panel refresh, so the key never locks. Use a non-touching unlocked check, refresh only on unlock and sign, and wipe on a `chrome.alarms` timer.
- **Medium M3: "Enable long posts" removes existing posting keys without listing them.** `EnableLongPostsView` (`EnableLongPosts.tsx:57-77`) lists only `droppedApps`; the `key_auths` diff lives in `AuthorizeBox` (`hiveBrowserKeyUi.tsx:160`), which nothing renders. A Keychain/PeakD posting key is silently revoked by an owner-signed update. List the removed `key_auths` and require the same checkbox.
- Low:
  - No sender check on `HIVE_BROWSER_KEY` (`background/index.ts:2230`). Require an extension page.
  - Chain id is taken from the server (`hiveHandler.ts:925`). Pin `HIVE_CHAIN_ID_HEX`.
  - `tx-params` without an `r.ok` check (`:909`; same at `:525`, `:735`).
  - `pendingImport` keeps an unused plaintext WIF (`:969-1040`). Remove it.
  - No confirmation before "Delete from browser" (`HivePostingKeyCard.tsx:145`).
  - The one-click publish skips the card's block check (`other/index.tsx:137`).
  - The UI shows "Enable long posts" against a vault without the routes. Hide it unless the capabilities are reported.

---

## 3. Vault fix lists

### 3.1 #769 (owner's PR; Hive flow B)

The #749 review findings are addressed: Hive lookups go through the gateway (`account-info`,
`chain-properties`, and a gateway failure is an error, never "not found"); keys are confirmed on
the device before any sign link or QR; `account_auths` are unticked by default; multisig is
never "Keep". It is current with develop, mergeable and has no lockfile drift; CI was still
building at review time.

- **Medium: the device check shows a cut-off key on 7.15.x.** `src/bun/index.ts:6515-6521` (`hiveShowRoleKey`, `showDisplay:true`) / `HiveSelfServe.tsx:126`. Hive is enabled from `minFirmware '7.15.0'` (`shared/chains.ts:372`). On 7.15 the firmware shows the STM key with `confirm_ethereum_address` (v7.15.0-rc29 `fsm_msg_hive.h:71`), which cuts it off without warning. 7.16 and later page it with `confirm_bytes` plus a QR. A 7.15 user "confirms" keys they saw only part of, then an outside wallet signs an owner rotation that can't be undone. **Gate the device key check (and so the self-serve paths) on `firmware >= 7.16.0` by version; on older firmware, ask the user to update.**
- **Medium: creation fee falls back to a hard-coded `'3.000 HIVE'`.** `HiveSelfServe.tsx:63-64` (`useState(DEFAULT_ACCOUNT_CREATION_FEE)` + `.catch(() => {})`) and `shared/hive-onboarding.ts:56-57,112`. This breaks the no-placeholder rule. Leave `fee` null until it loads, show an error, and build no `account_create` while it's null. Remove the constant and the stale "backend reads the live value" comment.
- Low:
  - `useConfirmedRoles` (`HiveSelfServe.tsx:146-148`) tracks confirmation by role only. Key it by `${role}:${key}` and add `key={activeKey}` on `<HiveOnboardWizard>`.
  - Moving the memo key makes encrypted memos unreadable (Desktop has no memo decryption). Add a warning on that row, or make moving the memo key opt-in.
  - Six orphaned #749 strings remain in all 15 locales. One (`m417cf313`) is false.
  - "Vault" naming: use "KeepKey Desktop" (`HiveSelfServe.tsx:331`, `HiveAccountPanel.tsx:358`).
- **Owner manual test before merge (throwaway account):**
  1. Default move (owner, active, memo) via HiveSigner: posting `key_auths` and `account_auths` unchanged; owner, active and memo equal the device keys.
  2. Untick "Move owner": the operation signs with the active key.
  3. The device shows the key in full and paged (7.16+). Cancel on the device: no sign panel appears.
  4. Dead gateway: the page says "Couldn't reach", not "not found".
  5. ACT and HIVE-paid creation: the fee shown matches the chain.

### 3.2 #753 Magi (when it comes back)

Blockers from the owner's review, unchanged:
- gateway routing: `broadcast-ops`, `tx-status`, `rc/{account}`, `account-info`, and SDK `indexerUrl`/`gqlUrls`/`mappingBotUrl` plus a `balances` provider, all through `${pioneerBase}`; see the gateway handoff §0;
- the `hive:sopadevs` 1% referral needs the owner's sign-off (leave it out);
- `bun.lock` is not regenerated (`make install` fails on this PR and everything stacked on it);
- BTC payout address checked only by regex; use `validateAddress`;
- `retryMagiSwap` goes straight to signing without showing the new minimum;
- `sendPrefill` leaks Magi's BTC deposit address into later sends.

Firmware gate, from the rc10 review: replace `HIVE_OPS_FIRMWARE_HASHES` and the empty-op probe
(`shared/magi-config.ts:64-89`, `bun/hive-ops-capability.ts`, used via `magi-runtime.ts:68-83`)
with a version check. `magi-runtime.ts:135` calls `wallet.hiveSignOperations` directly, so
develop's REST version gate never applies. **Risk to accept:** devices flashed with 7.17.0
rc1–rc9 report 7.17.0 but lack the handler. The Magi deposit (HiveSignTx) would sign and
broadcast, then the swap step fails, leaving funds in the user's Magi balance; withdrawing needs
HiveSignOperations too. This only affects RC-flashed devices.

### 3.3 #754 browser-key routes (when it comes back)

- **Medium:** `revoke` takes consent to drop other apps from the app's `allow_drop_apps:true`; the user sees a generic card. Compute `droppedApps` before approval, list them on the card, and add a `METHOD_LABEL_KEYS` entry.
- Refuse `dedicate` and a disabled `hive_enabled` **before** the card opens (the route is in `SIGNING_ROUTES`).
- Fix the test that can't fail (`hive-posting-authority.test.ts`, the anchored `not.toMatch`).
- `isValidHivePublicKey` says it checks the checksum but only checks length. Use `stmToPub`'s full check. (This finding came from the #749 review but the code is in #754.)
- Limit `/system/cipher-key-value` to `keepkey-client:` key labels with a fixed path; a path change would make every stored record undecryptable.
- `FIRMWARE_ACCOUNT_UPDATE_ACCEPTS_EXTERNAL_POSTING = false` is still right; change its comment to say "through 7.17.0 rc10 (KEEPKEY-195)".

---

## 4. Decisions for the owner

1. **#184 / #754 / #753 out of this release, closed (not left open as drafts)?** Recommended: close with a link here, to meet the "no open PRs" goal; sktbrd reopens them restacked. Alternative: draft.
2. **Node 18 → 20 for the extension** (`.nvmrc`, CI). Fixes #184's CI and lets #174 back in. Node 18 is EOL.
3. **Magi referral to `hive:sopadevs`**: sign off or remove (#753).
4. **Magi version gate vs RC-flashed devices** (§3.2): accept the risk, or keep Magi behind a flag that is off by default until the 7.17 release.
5. **#769 memo move**: default on with a warning, or opt-in.
6. **Firmware:** cut RC10, open the PR for `release/717-hive-operations`, schedule KEEPKEY-195.

## 5. Merge order

**Client (0.0.42):**
1. #179.
2. #171, #173. Close #172, #174.
3. sktbrd fixes #180, #181, #183 (and rebases #182 and the PRs above it), then merge #180 → #181 → #182 → #183. Each one: CI green, rebased on the one before.
4. Close #184 per decision 1.
5. Release per `RELEASE.md` (owner sign-off on the release PR and the GitHub release; Chrome only). Sync master back into develop.

**Vault:**
1. #770 → #771; re-run #772's Windows job → merge.
2. Gateway #37 deployed; #769 fixes → merge; close #749.
3. #760 and #763 once fixed (or close at the release cut).
4. sktbrd restack: #751 → #752 → #750 (fixed) → #755 (fixed), each rebased on develop.
5. Close #753/#754 per decision 1.

## 6. Verify before release

- **Client:**
  - `make type-check && make test && make lint && make prettier && make build` on develop after the merges; commit any autofix.
  - In the built extension: an approval card for a 7.16 device refuses Hive `signBuffer`/ops before approval; ETH send and token approve show the full recipient/spender; two tabs sending Hive requests at once get separate cards.
- **Vault:**
  - `make test-unit`, `make test-i18n`, `make typecheck` (no new errors vs develop).
  - Run the grep from the gateway handoff §5 against `projects/keepkey-vault/src`. It must print nothing besides comments.
  - Do the #769 manual tests (§3.1).
- **Nothing value-moving without owner approval:** owner/active rotations, swaps, sends.
