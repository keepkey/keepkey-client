# Next release handoff: KeepKey Desktop + extension 0.0.42, 2026-11-30

**For:** sktbrd and the agents landing the next KeepKey Desktop release and extension 0.0.42.
**Builds on:** `keepkey-stack/projects/keepkey-client/docs/handoffs/release-review-20261130.md`
(called "the review" below). This doc updates it with what happened on 11-30. Where the two
disagree, this doc wins.

**Repos and paths**

| Repo | GitHub | Local |
|---|---|---|
| Desktop | `keepkey/keepkey-vault` | `keepkey-stack/projects/keepkey-vault-v11` (app: `projects/keepkey-vault/`) |
| Extension | `keepkey/keepkey-client` | `keepkey-stack/projects/keepkey-client` |
| Gateway | `BitHighlander/keepkey-gateway` | local worktree of `master` |

**Any push changes a head. Re-check a line number at the current head before acting on it.**

---

## 1. Status at a glance

| Repo | Branch / tip | State |
|---|---|---|
| Desktop | `develop` `3d2013844` (11-30, after the #752/#755 fast-forward) | 37 first-parent entries since `v1.7.4` (`8f7eee017`). `package.json` still says 1.7.4: no version bump yet, and no target chosen (owner decision 16). CI on the tip is running (see §2.3). Every PR meant for this release has landed. 8 PRs are still open on GitHub: 6 only need closing (#750, #751, #752, #755, #760, #763), and 2 are out of this release (#753, #754). See §2.2. |
| Extension | `develop` `7702933`, `master` `596222b` (0.0.41) | Nothing changed since the review. All 10 open PRs are at the heads the review recorded, so every finding is still open at the file and line the review gives. |
| Gateway | `master` `5dae33b6a` (merge of #43), **live** | 14 PRs merged 11-29/11-30 (#30–#43). No open PRs. #43's deploy needed three tries during a Cloudflare Workers degradation. The third run passed every post-deploy check (warm, provider parity, Litecoin, blue alias), and `/api/v1/health` reports `5dae33b6a…`. Server-Timing from the warm check: oracles.cc cold 6.1 s (auth 0.24 s, portfolio 5.3 s), warm 6.8 s (auth 0.04 s, portfolio 6.5 s = the deadline); api-blue warm 0.27 s. The earlier 14.8 s did not recur, and the login check is not the bottleneck. |

---

## 2. KeepKey Desktop next release

### 2.1 What is on develop since v1.7.4 (user-facing)

None of this is in the `v1.7.4` tag. `eed0d55d5` (#768) is the merge of master (v1.7.4) back into develop.

**Hive**

| Change | Merge | Notes |
|---|---|---|
| Bring an existing Hive account to the KeepKey, posting key kept (flow B, KEEPKEY-214/188) | `e50941fd3` #769 | Takes over #749 (GitHub shows #749 as MERGED). Keys are shown on the device only on 7.16+ (`324a2382a`). The creation fee is never guessed; `DEFAULT_ACCOUNT_CREATION_FEE` is gone from `src`. Needs gateway #37 for dotted names. |
| Hive message and operation signing need firmware 7.17.0 | `8325b7a4d` (`ad5b4e9ce`) | Gate `HIVE_OPERATIONS_MIN_FIRMWARE`, `rest-api.ts:1833`. |
| Hive receive reads the `{ publicKey }` object | `c2948d879` #746 | |

**Signing and confirm screens**

| Change | Merge |
|---|---|
| Signing dialog scrolls and keeps its buttons in view | `e45a179c9` #770 |
| Firmware, PIN, pairing and staking dialogs stay inside the window | `0dc7eb126` #771 |
| Full validators, keys and arguments on confirm screens | `1da52dd98` #772 |
| Mirror of the KeepKey screen while signing; full account on the device sketch; Hive mirror built from wire values | `dcbc88c22` (#750 restacked: `c62a6080d`, `2dac1d8d1`) |
| Preflight console for signing review, onboarding and firmware flash; account never shortened while confirming | `48b327ca3` #748 |
| Change outputs without a KeepKey path are reviewed as sends | `c7e9737a1` #759 |

**Send and tx-watch**

| Change | Merge |
|---|---|
| Max send: one TON reserve; L1 fee buffer on Base/Optimism only; "device text" label only when true; Zcash amount in `zcash_format_amount` text; no device-text claim for AVAX | `fa84e0da2` (#760 restacked: `c7c91fc1a`, `95715d82c`, `b24cc3012`, `00d2a6124`) |
| Tx-watch backs off a chain whose rescan keeps failing | `9492ee39c` (#763 restacked: `ea7fc9ae5` = PR head `6a40383ea` patch-identical, review fixes `5972ef884`) |
| Zcash locked-funds error shows on NEAR Intents MAX | `a7861d4b1` |
| Monero signing on Windows x64 | `3a110b094` #758 |

**Portfolio, tokens, DeFi, NFTs**

| Change | Merge | Needs |
|---|---|---|
| NFTs section on Solana and EVM chain pages (KEEPKEY-215): opt-in "Scan for NFTs", stored in the DB, data and images only from the gateway, manual add, hide/safe/rename. Solana page now shows its DeFi panel | `b63311c99` (`2697b7a93`) | gateway #35 |
| Each Meteora position is its own DeFi entry; a Solana refresh keeps DeFi | `b4ec94e68` (`344b384d4`) | gateway #33 |
| Solana rows keep their DeFi positions | `a9eba952c` | |
| Thin-market token values shown with an illiquid mark | `974654e74` | gateway #36 |
| Illiquid value on DeFi positions | `bbce03a1e` | gateway #38 |
| Mark a filtered DeFi position as safe | `182ca1b03` | |
| Rename a token the providers can't name | `8ed94f6f6` | |
| A token marked safe always shows, even with no price | `21b4a4836` | |
| Balances load after switching KeepKeys without pressing Refresh | `e6c248c2f` | |
| Activity keeps partial history from a failing provider | `34f1945a1` #766 | |
| Native ETH on Arbitrum, Optimism and Base is ETH | `5a73774a2` #745 | |

**Other**

| Change | Merge |
|---|---|
| Right-click menu on the chain list (hide, refresh, copy) | `e37f4c1f4` #747 |
| Audit v8 fixes: REST refuses rebound hosts, wallet data needs auth, pairings bound to origin | `d1c1790f2` #756 (`ee3aa9da7`) |
| Official chain logos without a disc or glow | `fd14d260f` (#751 cherry-pick) |
| Address book shows the wallet's own Zcash unified address | `548959340` #765 |
| "Saved recipients" tab label shows in full | `791f0e654` #762 |
| Translated passkey errors; passkey tests in CI; Portuguese catalog cleanup | `86a1fa6c5` #761, `fefd84a1f` #764 |
| Docs and i18n test fix | `dd4f3177b`, `f5675a0bc`, `7a019c717` |

### 2.2 Open PRs: what to do with each

The review's restack order (`develop → #770 → #771 → #772 → #769 → #751 → #752 → #750 → #755`)
is done. Every PR meant for this release is on develop. What's left is closing the fork PRs, which
GitHub can't mark as merged because they landed as restacked branches.

**Before closing any PR:** `docs/handoffs/` is untracked in keepkey-client (`git status`:
`?? docs/handoffs/`), so this doc and the review exist only on this machine. Commit and push
both (or post their text) first, and put full GitHub URLs in the close comments, not file names.

| PR | Head | On develop? | Action |
|---|---|---|---|
| #750 signing mirror (sktbrd) | `7dd7bc82c` | Yes, restacked, merged in `dcbc88c22`. The review's High (`short(account)` on the device sketch) is fixed in `2dac1d8d1`. | **Close** with: "Landed restacked in `dcbc88c22` (`c62a6080d` + `2dac1d8d1`). See <full GitHub URL of this doc>." |
| #751 chain logos (sktbrd) | `958a313d4` | Yes, cherry-picked as `fd14d260f` with the `chainLogos.ts` comments fixed. | **Close** with: "Landed as `fd14d260f` (comments in `shared/chainLogos.ts` updated)." |
| #760 max send (sktbrd) | `8191ebd00` | Yes, cherry-picked as `c7c91fc1a`, merged in `fa84e0da2` with 3 fix commits: `95715d82c` (one TON reserve, which also fixes the duplicate `const nanoTon` SyntaxError; Base/Optimism-only L1 buffer; device-text label only when true; tests in `max-send.test.ts`, `device-amount.test.ts`, `evm-max-send.test.ts`, which tie `ton.ts` to `max-send.ts`), `b24cc3012` (Zcash review amount in `zcash_format_amount` text), `00d2a6124` (no device-text claim for AVAX). | **Close** with: "Landed in `fa84e0da2` (`c7c91fc1a` + `95715d82c`, `b24cc3012`, `00d2a6124`)." |
| #763 tx-watch backoff (louzoshi) | `6a40383ea` | Yes, patch-identical `ea7fc9ae5` + review fixes `5972ef884`, merged in `9492ee39c`. `5972ef884` covers all three review asks (backoff reset only on a forced success, `max(started, w.added)` outage credit, `poke()` keeps the backoff), each with a test that fails when its fix is reverted. | **Close** with: "Landed in `9492ee39c`; your commit is `ea7fc9ae5`, review fixes in `5972ef884`. Thank you." |
| #752 swap preflight picker (sktbrd) | `6f0940711` | Yes. Restacked and merged as `1731f3161`; develop fast-forwarded to `3d2013844`. #750's full mirror code on develop replaced #752's minimal copy of it; #752 keeps its own swap mirror (`eth-device-screens.ts`, `eth-device-tokens.ts`). | **Close** with: "Landed restacked in `1731f3161` (develop `3d2013844`)." |
| #755 pairing preflight (sktbrd) | `a87395a72` | Yes. Restacked with the review fixes (`1776778ca`) and merged as `3d2013844`. Warnings are classified from `request.origin`, plus a url/origin mismatch warning; develop's observed-origin line and `/auth/pair` audit log are kept; `__tests__/pairing-approval-ui.test.ts` covers it. | **Close** with: "Landed restacked with the review fixes in `3d2013844`." |
| #753 Magi Hive/HBD swaps (sktbrd) | `985c86f3d` | No | **Not in this release. Close** with a link to the review §3.2 (blockers unchanged; Hive-out needs a released 7.17). Owner decision 1. |
| #754 browser posting key routes (sktbrd) | `82f491638` | No | **Not in this release. Close** with a link to the review §3.3 (only consumer is client #184, also out; KEEPKEY-195 unfixed in RC10). Owner decision 1. |

**How #752 and #755 landed.** One agent built `ready/restack-752-755` (develop `dcbc88c22` plus
two signed `--no-ff` merges) and resolved the conflicts with #750 and the locale files; two
independent reviewers approved it with no blocking findings. Its direct test runs: 22 files,
129 pass. develop was then fast-forwarded to it (`3d2013844`, no rebase, no force-push). The
branch had no CI run of its own; develop CI on `3d2013844` is the first. Follow-up from the
review: `eth-device-tokens.ts` (`FIRMWARE_TOKENS_V7160`) duplicates the JSON token tables in
`bun/calldata-decoder.ts`; unify them so they can't drift.

The #769 Lows (review §3.1) are done in `8f726020b`, which is on develop. `useConfirmedRoles` is keyed
`${role}:${key}` and the wizard by the active key; the memo row warns and moving memo stays the
default (owner decision 5); "Vault" is "KeepKey Desktop" in 15 locales. The commit removed 5
orphaned #749 strings, including the false `m417cf313`; the review counted 6. Run
`make test-i18n` to confirm no orphan is left.

### 2.3 CI notes

- The tip is `3d2013844`. Run **46536731671** passed in full, including macOS arm64 (emulator PIN and Zcash NU7). The earlier `dcbc88c22` run was cancelled as superseded.
- The last two finished failures were runner shortages, not tests: 46528108569 (`1da52dd98`) and 46475330933 (`e6c248c2f`). "Build (macOS arm64)" was cancelled with no steps run. GitHub's annotation: "The job was not acquired by Runner of type hosted even after multiple attempts". Every other job in both runs passed.
- Other "cancelled" runs are concurrency superseding (`.github/workflows/build.yml`: `group: build-${{ github.ref }}`, `cancel-in-progress: true`).
- **Coverage gap.** Only the arm64 leg runs the emulator tests (`make test-emu-pin`, `make test-emu-zcash-nu7`). The last green arm64 runs were 46520732767 (`e45a179c9`, #770) and 46487818952 (`b4ec94e68`). So #771, #772, #769, #763, #760, #750, #752 and #755 have **no completed arm64/emulator run yet**. #769, #763, #760 and #750 were pushed together as `dcbc88c22`, and #752 and #755 as `3d2013844`; none of them had a run of their own.
- **Do not tag until a full run on the release head is green, including macOS arm64.** If arm64 keeps failing to get a runner, re-run only that job; don't push to retrigger.

### 2.4 Firmware gates (state these in the release notes)

Source of truth: `projects/keepkey-vault/src/shared/firmware-versions.ts`.

| Needs | Features |
|---|---|
| **7.15.0** | Hive enabled (`shared/chains.ts:372`). Flow B's `account_update` is signed by the old wallet and needs no new firmware (#769 body). |
| **7.16.0** | Hive key check on the device (`HIVE_FULL_KEY_DISPLAY_MIN_FIRMWARE`, `bun/index.ts:6522`), so also flow B and self-serve; Safe signing (`index.ts:8700`); address-book clear-sign (`index.ts:87`, `AddressBookView.tsx:70`); seed and passkey tools (`Dashboard.tsx:2093`); `ERC7730_MIN_FW`, `CERTIFIED_CLEARSIGN_MIN_FW` (Solana) |
| **7.17.0** | Hive message + operation signing (`HIVE_OPERATIONS_MIN_FIRMWARE`, `rest-api.ts:1833`; 7.15/7.16 answer "Unknown message"); Monero (`MONERO_MIN_FIRMWARE`); Zcash send and shield (`ZCASH_NU7_MIN_FIRMWARE`, `shared/zcash-nu7.ts`, `chains.ts:317`); DGB Taproot (`bun/chain-scan.ts:24` + flag); Solana host LUT (`solana-lut-resolver.ts:30`); ERC-7730 typed data and embedded (`shared/erc7730-support.ts`); certified dynamic schema (`certified-evm-envelope.ts:43`); approve spender name (`evm-schema-registry.ts:348`); Tron stake/vote (`tron-preview.ts:112`); priority-only both lists (`calldata-decoder.ts:541`); UR rules (`uniswap-ur.ts:82`); POL naming (`erc7730-describe.ts:90`); Safe on non-mainnet or delegatecall (`safe-tx.ts:121`) |

Firmware state (from the review): 7.16.0 is a pre-release on the beta channel. **7.17 has no
release.** RC10 `f443f1356` is CI-green (run 46345186371) but untagged; the newest tag is RC6,
which lacks Hive ops and message signing. KEEPKEY-195 is unfixed in RC10 (blocks #754/#184).

So for this Desktop release, everything in the 7.17.0 row is hidden or refused for real users.
Say that plainly in the notes.

Stable firmware is 7.14.3 (GitHub Latest; there is no 7.15 release). Hive (7.15+) and the 7.16
row need the 7.16.0 beta firmware, which Desktop offers only on the beta channel (Alpha Firmware
toggle, `firmware-versions.ts:286`). The 7.17 row needs a firmware that isn't released. So on
stable firmware a user gets no Hive at all: no flow B, no self-serve.

Known inconsistency: the 7.15.0 "Hive Support" entry in `FIRMWARE_VERSION_MAP` has a comment
saying rc28 registers `HiveSignMessage`/`HiveSignOperations`. That contradicts the 7.17.0 gate.
Fix the comment (owner decision 9).

### 2.5 Manual checks still needed before release

| # | Check | Who | Source |
|---|---|---|---|
| 1 | **#769 Hive flow B, throwaway account only.** (a) Default move (owner, active, memo) via HiveSigner leaves posting `key_auths` and `account_auths` unchanged; owner/active/memo equal the device keys. (b) Untick "Move owner": the op signs with the active key. (c) 7.16+: full, paged key on the device; cancel on the device shows no sign panel. (d) Gateway dead: page says "Couldn't reach", not "not found". (e) ACT- and HIVE-paid creation fee matches the chain. Also try a dotted account name (needs gateway #37, now live). | Owner (value-moving) | review §3.1; #749 body item unticked; #769 "Before merge" not recorded as done |
| 2 | **KEEPKEY-217: EVM NFT live scan.** Still open. Each EVM scan costs up to 5 paid Zerion calls and isn't cached (§4.3 item 5; Zerion price unchecked). Pick one EVM address that holds a known NFT before starting, scan it on one network, once; don't force or repeat. Also the NFT epic "done when": the 10 DegenQuest Meteora position NFTs show as cards with their value. | Agent | `keepkey-stack/projects/keepkey-vault-v11/docs/handoffs/nft-epic-20261130/README.md`; gateway #35 verified only Solana live |
| 3 | **#760 max send:** TON max on a funded wallet, Base max, a BTC send. Compare the review amount with the device screen. | Owner approval (real funds) | #760 body |
| 4 | **#763 tx-watch:** never tested in the app. No fixture (no-mocks rule): the evidence is `tx-watch.test.ts` (in `make test-unit`), where each `5972ef884` fix has a test that fails when the fix is reverted. No in-app check required. | Agent | #763 body, `5972ef884` |
| 5 | **#770 / #771 / #772 layout and full values** in WebKit, a packaged build, and on a device. #771 changed staking from reading the code, never rendered. #772's changed rows were never rendered. Include a long Hive key, a long validator, and a long EVM argument. | Agent, real UI | #771, #772 bodies |
| 6 | `make test-unit`, `make test-i18n`, `make typecheck` (no new errors vs develop) | Agent | review §6 |
| 7 | Gateway-handoff §5 grep against `projects/keepkey-vault/src` prints nothing but comments, with the added `vsc\.eco\|milohpr\|okinoko\|techcoderx` terms | Agent | `keepkey-stack/projects/keepkey-client/docs/handoffs/vault-hive-via-gateway-20261129.md` §0, §5 |

### 2.6 Release SOP

- Load the **`keepkey-vault-release`** skill (`~/.claude/skills/keepkey-vault-release`) and follow it: preflight, version bump (develop is still 1.7.4; target is owner decision 16), build-signed, upload-dmg, sign-release-intel, release-sums, publish, merge-back PRs. Never run `build-signed` and `sign-release-intel` at the same time.
- **Publish as pre-release. Never Latest.** Note: the `v1.7.4` GitHub release is currently marked **Latest** (published 2026-11-27T22:11Z), which breaks this rule. A `v1.7.3` Draft also still exists. Owner decision 7.
- **Tag only when ready for signing:** signed annotated tag after CI (including Windows and macOS arm64) is green on the exact release head, and before `build-signed`.
- Release train goes to master through the skill's flow, not a direct develop→master PR.
- macOS signing and notarization need the owner's Apple credentials.

### 2.7 Follow-ups (not blocking)

- **`/hive/sign-message` checks only length.** `rest-api.ts:2665` refuses 0 or >1024 bytes but has
  no 0x20–0x7e printable check, unlike rc10 (`hive.c:859-864`, per the review §2.2). A message
  that fails the firmware check fails only after the user approved. Low priority: the route is
  gated to 7.17.

---

## 3. Extension 0.0.42

### 3.1 State

Nothing changed since the review. Heads: #179 `596222b`, #180 `7b97173`, #181 `4eb8b6f`,
#182 `3ee0d0d`, #183 `03a4c6b`, #184 `2d8a6fa`; dependabot #171 `bb74181`, #172 `f26d085`,
#173 `581665e`, #174 `0414c9e`. All report MERGEABLE.

CI: #171, #173, #174, #179 green. #172 fails build, eslint, vitest. #180–#183 fail only
`request-copilot-review` (config issue, ignore). #184 fails vitest (Node 18 `crypto is not defined`) and `request-copilot-review`.

### 3.2 Merge order and per-PR actions

| Step | PR | Action | Open findings (re-checked 11-30 at the heads above) |
|---|---|---|---|
| 1 | #179 sync 0.0.41 → develop | **Merge first** | none |
| 2 | #171 postcss 8.5.32 | **Merge** | none |
| 2 | #173 fflate 0.8.3 | **Merge** | none |
| 2 | #172 typescript 7 | **Close**: build, eslint, vitest fail; toolchain not ready for TS 7 | n/a |
| 2 | #174 cross-env 10 | **Close**: needs Node ≥20, repo pins 18.19.1 (`.nvmrc`). Its CI is green only because CI never runs `cross-env` (used by `dev`, `dev:firefox` and the Firefox scripts), so merging would break `make dev`. Reopen after a Node 20 bump (owner decision 2) | n/a |
| 3 | #180 approval cards | **Merge after fixes** | **High** `pages/side-panel/src/approval/evm/txTypes/legacy.tsx:69,72` renders `shortAddresses(to)`; show the full address. **High** `pages/side-panel/src/approval/ClearSignReportCard.tsx:176,179` shortens spender and token; show both in full. **Medium** predicted-balance rows (`:146-158`) show account and asset id only in the hover title. |
| 4 | #181 Hive fixes (KEEPKEY-191) | **Merge after fixes** | **High** (also on develop and in shipped 0.0.41) `chrome-extension/src/background/firmware.ts:22` `REQUIRED_HIVE = 7.15.0` gates message signing (`hiveHandler.ts:653`) and ops (`:763`). Add a 7.17.0 minimum for those two; keep 7.15.0 for transfers. This matches Desktop (`rest-api.ts:1833`). **Medium** `hiveHandler.ts:415` keeps the page's `requestInfo.id`; always assign `uuidv4()`. **Medium** `hiveHandler.ts:507,656,766` leak the controlled account name before any grant. **Medium** `packages/shared/lib/utils/hiveApproval.ts:459` blocks on string bytes, not total `bytes`. **Medium** `hiveApproval.ts:508-512` `isPrintableText` accepts tab/LF/CR and non-ASCII; use 0x20–0x7e. **Low** "or sign with the browser posting key" text at `:463` and other #184 leftovers; signBuffer `is_text` mismatch at `:487`. |
| 5 | #182 asset-first side panel | **Merge** (already stacked on #181) | Lows only (review §2.3); follow-ups OK. Regenerate the hand-edited lockfile with `make install`. |
| 6 | #183 ghost approvals (KEEPKEY-192) | **Merge after fixes** | **High** `packages/shared/lib/utils/approvalEvents.ts:71` picks an older actionable event over the one in progress (`methods.ts:161` writes `status:'approved'`); prefer the in-progress event. Mediums in review §2.4 (signatures never finish in storage; approve after revert warning fails after signing). |
| 7 | #184 browser posting key | **Close for 0.0.42** with a link to the review §2.5 | Needs Desktop #754 released and KEEPKEY-195 fixed. Owner decision 1. |
| 8 | (new, optional) per-xpub carry fix | **Recommended for 0.0.42** | See §3.3. Owner decision 10. Who: sktbrd, as a new PR to develop (no open PR touches the portfolio code), opened after #183 merges and merged before the release. |
| 9 | Release | Per `keepkey-stack/projects/keepkey-client/RELEASE.md` (owner signs off the release PR and GitHub release; Chrome only). Sync master back into develop. | |

#180 ⊂ #181 ⊂ #182 ⊂ #183 ⊂ #184 is one linear stack on develop `7702933`. Instead of fixing each PR and rebasing four branches, the fixes land as commits on top of #183's head in one candidate PR to develop. Merging it puts #180–#183's heads on develop, so GitHub marks them merged.

Release-notes line: with the 7.17.0 gate, Hive `signBuffer` (dApp login) and operations are refused in the extension for every user until 7.17 ships. Transfers keep working on 7.15+.

Close comments for #172, #174 and #184 that link to the review need the docs committed and pushed first (§2.2 note); use full GitHub URLs.

### 3.3 Extension and the 11-30 gateway changes

No extension change is **required** to stay correct. Portfolio code is
`chrome-extension/src/background/portfolioBalances.ts`; it is the same on develop and in shipped
0.0.41, and no open PR touches it.

| Gateway behaviour | Extension today | Change? |
|---|---|---|
| Late chains listed in `meta.failures` as `timeout` (gateway #39/#42: 5 s balances, 6.5 s response; `container/src/portfolio.ts:20-21`) | Any reason not starting "Price unavailable" adds the caip to `failedCaips` (`portfolioBalances.ts:53-56`); last-known rows for that caip are kept (`:113-118`). | **Gap, fix recommended.** Rows are matched by caip only. BTC sends several xpubs under one caip (`chainConfig.ts:127-170`; LTC has two). If one xpub times out and another answers, the caip is "fresh", so the timed-out xpub's last-known balance is dropped and the BTC total silently under-counts. Fix: keep `pubkey` on normalized rows (`chrome-extension/src/background/index.ts:713-726` drops it), carry rows by caip+pubkey, add a test. Optional gateway side: add `pubkey` to timeout failures. |
| Same, on a first load with no cache | `error` stays null for per-chain failures (by design, `portfolioBalances.test.ts:197-210`). A timed-out chain is just missing until the next refresh. `meta.staleChains` / `meta.degraded` are not read. | Follow-up: a "some chains still loading" notice (owner decision 11). |
| `Price unavailable: timeout` | Not treated as a failed chain; tested with that exact string (`portfolioBalances.test.ts:214-225`). Natives borrow a price or set `priceUnavailable` (dash, not $0) via `backfillNativePrices` (`index.ts:490-519`). | Minor follow-up: tokens get no `priceUnavailable`, so a timed-out token price shows $0. This happens more often now. |
| `illiquid`, `indicativePriceUsd`, `indicativeValueUsd` (gateway #36/#38) | Rows are copied field by field (`index.ts:713-758`); unknown fields are dropped. Totals unchanged. DQS and GOLD show $0. | Optional feature: show indicative value with an illiquid mark, never counted (owner decision 12). |
| `defiPerPosition`, `/api/v1/nfts/scan`, `/api/v1/nfts/image` | Not used (no `includeDefi`, `defiPositions`, `/nfts`, `staleChains` in develop or any PR). | None. |
| TRON TRC-20 (gateway #31, `eca0a8176`) | Tron still split per the note at `portfolioBalances.ts:21-24`. | Optional: drop the split once TRC-20 rows are confirmed live. Not for 0.0.42. |

---

## 4. Gateway

### 4.1 What changed for clients (11-29/11-30)

| PR | Merge | Change for clients | Live-verified? |
|---|---|---|---|
| #30 | `c2a28efc1` | Hive reads `GET /api/v1/hive/rc/{account}`, `account-info/{name}`, `chain-properties`. Magi routes: `POST /api/v1/magi/indexer/v1/graphql` (one fixed pool query), `POST /api/v1/magi/api/v1/graphql` (only SDK 0.0.3 `getAccountRC` and `simulateContractCalls`, byte for byte), `POST /api/v1/magi/btc-mapping`, `GET magi/balance`, `deposit`, `withdrawals`. Data only; Desktop builds the ops. | Ledger query variable types never checked against api.vsc.eco |
| #31 | `eca0a8176` | TRON USDT (TRC-20) in the portfolio, priced. A token read failure fails the whole TRON chain read (clients keep last-known). | No |
| #32 | `f188b0612` | Meteora DAMM v2 positions as one Solana DeFi entry per owner; Token-2022 fungibles as tokens; DQS in the catalog. Limit: first 500 position NFTs per owner (`container/src/meteora.ts:132`). | |
| #33 | `c3947c3a0` | Opt-in `defiPerPosition:true`: one DeFi entry per Meteora position. Without it, output is unchanged (released Desktops). | |
| #34 | `7502843ea` | Meteora pool price values only coins inside positions; the treasury's 2.1M DQS stays unpriced. | |
| #35 | `ead6af9a8` | `POST /api/v1/nfts/scan {networkId, address, force?}` (only when the user presses Scan); `GET /api/v1/nfts/image/<sha256>` serves only scanned images (https, no IP literals, 2 MB, no SVG). Holdings cached 24 h; metadata/images 30 days. | Solana yes; **EVM no** |
| #36 | `6abc8e4f1` | `illiquid:true`, `indicativePriceUsd`, `indicativeValueUsd` for DQS (Meteora DQS/SOL) and GOLD on Base (Aerodrome GOLD/WETH). `priceUsd`/`valueUsd` stay 0. Fixed list in `container/src/illiquid.ts`; 5 min cache. | |
| #37 | `ea40f0796` | Hive `rc`, `account-info` and history accept existing names with dots (≤16 chars, each part valid). Registration still refuses dots. Unblocks Desktop #769. | **No**; deploy live but post-deploy checks skipped |
| #38 | `c52a9b4b7` | DeFi positions Zerion values at $0 but holding a listed thin-market token get `illiquid` + `indicativeValueUsd`; `balanceUsd` stays 0. | |
| #39, #42 | `b57b5a233`, `69a5dc17d` | Portfolio no longer waits for history warmup. Deadline 5 s balances / 6.5 s response. Late chains appear in `meta.failures` as `timeout`. Provider timeouts: Zerion 7 s, Solana RPC 6 s, market 6 s. `portfolio_timing` log per request. Solana balances above 2^53 lamports read instead of rejected. | |
| #40, #41 | `ff1213181`, `c614971ce` | Post-deploy warm check (`container/live/portfolio-warm.ts`, `.github/workflows/deploy.yml:54,62`). Budgets: cold 12 s, warm 8 s. | |
| #43 | `5dae33b6a` | `Server-Timing: auth;dur=…, portfolio;dur=…` on portfolio responses; logs a login check over 1 s; the warm check prints the header (`container/src/http.ts`, `container/live/portfolio-warm.ts`). Meant to explain the 14.8 s. | **Not deployed**: `make deploy` failed (run 46535635116) |

### 4.2 Deploy behaviour

- **Every merge to master runs `make deploy`.** Batch merges where you can; each merge is a rollout.
- After `make deploy`, the workflow runs the warm check: a cache-only portfolio request (Vitalik's EVM address + a Solana fixture), cold then warm, against oracles.cc, then against `api-blue.keepkey.info` inside "Verify blue gateway alias". Then provider parity and Litecoin discovery.
- **A failed warm check does not roll back.** The code is live; only the later checks are skipped.

Warm-check results per deploy:

| Run | PR | oracles cold | oracles warm | Result |
|---|---|---|---|---|
| 46521966486 | #39 | (no warm step yet) | | success |
| 46522593261 | #40 | 10,310 ms, 3 balances, 4 failures | n/a | FAIL (old 8 s budget) |
| 46523113273 | #41 | 9,349 ms, 1 failure (ETH timeout) | 9,345 ms, 356 balances, **356 "Price unavailable: timeout"** | FAIL (warm > 8 s) |
| 46523712380 | #42 | 6,125 ms, 1 failure | 6,700 ms, 356 balances, **356 unpriced** | PASS (blue: 629/244 ms, 356 priced, 0 failures) |
| 46534372506 | #37 (live) | 7,168 ms, 4 failures (ETH timeout + Solana price timeouts) | **14,781 ms**, 1 failure | FAIL; parity, Litecoin, blue alias skipped |
| 46535635116 | #43 | | | FAIL at `make deploy` (CF API 503 on the Worker upload); every later step skipped |

Red runs: #40, #41 and #37 at the warm step; #43 at `make deploy`.

### 4.3 Follow-ups

1. **Response deadline does not hold end to end.** #42 promises 6.5 s; the #37 warm request took 14.8 s. Timers start at `container/src/portfolio.ts:172` (`startedAt` inside `getBalances`), so auth, body parsing, Worker→container dispatch and container start during rollout are not counted. Re-run #43's deploy (item 3), then read the Server-Timing output from #43's warm check; the `portfolio_timing` log around 23:14Z also helps find the ~8 s.
2. **Warm check passes with zero prices.** `container/live/portfolio-warm.ts:26-29` checks only status and time, not `meta.failures`. The #42 run passed with all 356 rows unpriced. Fail or warn when failures cover most rows.
3. **Re-run #43's deploy (run 46535635116).** It failed on a transient Cloudflare API error. The re-run deploys the Server-Timing change (item 1) and runs the warm check, parity, Litecoin and the blue alias against the new revision, which also covers the #37 revision never having had those checks (owner decision 8).
4. **EVM NFT scan not live-verified** (#35). Ties to Desktop KEEPKEY-217.
5. **Zerion NFT cost.** Each EVM scan fetches `nft-positions` for all Desktop EVM chains (up to 5 paid calls), keeps one networkId, and does not cache the Zerion result (`container/src/nfts.ts:63-98`, `container/src/zerion.ts:360-368`). Scanning one address on N networks costs up to 5N calls. Cache the all-chain result per owner. Zerion's per-call price for this endpoint is unchecked.
6. **GOLD/WETH LP token unvalued** (`container/src/illiquid.ts:11-30`); fixed pool list.
7. **Magi ledger GraphQL (#30)** never checked against api.vsc.eco after deploy.
8. **Docs stale:** `README.md:40-43` and `docs/BLUE-CUTOVER.md` say api.keepkey.info "remains legacy green". It routes to the gateway first (`wrangler.jsonc:9-13`, `src/takeover.ts`) with fallback to green on 401/404/405.
9. **#37 PR body** ends with an AI attribution line; edit it out (owner's no-attribution rule). #43's body is clean.

---

## 5. Decisions waiting on the owner

From the review §4 (still open):

1. **#184 / #754 / #753 out of this release, closed** (recommended, meets "no open PRs") or left as drafts.
2. **Node 18 → 20 for the extension** (`.nvmrc`, CI). Fixes #184's CI, lets #174 back in. Node 18 is EOL.
3. **Magi referral to `hive:sopadevs`**: sign off or remove (#753).
4. **Magi version gate vs RC-flashed devices** (review §3.2): accept the risk, or keep Magi behind an off-by-default flag until 7.17 ships.
5. **#769 memo move**: implemented as default-on with a warning (`8f726020b`); owner to confirm or flip.
6. **Firmware**: cut RC10 (`f443f1356`), open the PR for `release/717-hive-operations`, delete `rehearsal/7.17.0-rc10-hive-spike`, schedule KEEPKEY-195.

New on 11-30:

7. **`v1.7.4` is marked Latest on GitHub** (2026-11-27T22:11Z). Switch it back to pre-release? Also delete the stale `v1.7.3` Draft?
8. ~~Gateway #37 live without parity checks~~: resolved; #43's deploy ran them all green.
9. **Fix the 7.15.0 Hive comment** in `firmware-versions.ts` (claims rc28 has `HiveSignMessage`/`HiveSignOperations`) to match the 7.17.0 gate. Recommended: yes, one-line comment change.
10. **Extension per-xpub carry fix** (§3.3) in 0.0.42, or a follow-up? Recommended: 0.0.42; it is small and stops a silent BTC/LTC under-count.
11. **"Some chains still loading" notice** in the extension when `meta.failures` has `timeout` entries: now or later?
12. **Illiquid indicative value in the extension** (mark, never counted, as Desktop does) or keep $0 for now?
13. **Release gate on macOS arm64:** wait for a completed arm64 run (the only emulator PIN and Zcash NU7 coverage) on the release head? Recommended: yes.
14. ~~Close the landed PRs~~: done 11-30. #750, #751, #752, #755, #760 and #763 are closed with notes.
15. **Warm check strictness** (§4.3 item 2): fail or only warn when most rows are unpriced?
16. **Desktop version number**: 1.7.5 or 1.8.0? This release adds new features (NFTs, Hive flow B, preflight console).

---

## 6. Verify before release

### KeepKey Desktop

- [ ] This doc and the review committed and pushed in keepkey-client before any PR is closed; close comments use full GitHub URLs.
- [x] #752 and #755 restacked, independently reviewed and on develop (`3d2013844`).
- [x] Develop CI green on `3d2013844`, including macOS arm64 and its emulator tests (run 46536731671, success). This is the first full run covering #769, #770–#772, #750, #752, #755, #760 and #763.
- [x] Fork PRs #750, #751, #752, #755, #760 and #763 closed, each with a note saying where it landed (#749 shows as merged).
- [ ] #753, #754 closed (or left as drafts) per decision 1.
- [ ] Version bumped from 1.7.4 to the number from decision 16.
- [ ] CI fully green on the exact release head, **including macOS arm64** (emulator PIN + Zcash NU7) and Windows.
- [ ] `make test-unit`, `make test-i18n`, `make typecheck`: no new errors vs develop.
- [ ] Gateway-handoff §5 grep on `projects/keepkey-vault/src` prints only comments.
- [ ] Owner ran #769 flow B on a throwaway account, including a dotted name (§2.5 item 1).
- [ ] KEEPKEY-217 EVM NFT scan checked live; the 10 DegenQuest Meteora position NFTs show with value.
- [ ] #770/#771/#772 screens rendered in a packaged build and on a device, with long values.
- [ ] #760 max send checks done, if the owner approves real funds.
- [ ] Release notes list the 7.16.0 and 7.17.0 gates (§2.4) and say 7.17 features are not available yet.
- [ ] Release notes say stable firmware is 7.14.3: Hive (7.15+) and the 7.16 row need the 7.16.0 beta firmware; the 7.17 row needs a firmware that isn't released.
- [ ] Signed tag only when ready for signing; published as **pre-release**, never Latest; merge-back PRs opened.

### Extension 0.0.42

- [ ] #179, #171, #173 merged; #172, #174, #184 closed with notes.
- [ ] #180, #181, #183 fixes in; #180 → #181 → #182 → #183 merged, each CI-green.
- [ ] `make type-check && make test && make lint && make prettier && make build` on develop after the merges; commit any autofix.
- [ ] In the built extension: on a 7.16 device, Hive `signBuffer` and ops are refused before the card; ETH send and token approve show the full recipient and spender; two tabs sending Hive requests at once get separate cards.
- [ ] Per-xpub carry fix in, with a test (if decision 10 says 0.0.42): a BTC wallet where one xpub times out keeps its last-known balance.
- [ ] Release per `RELEASE.md`; master synced back into develop.

### Gateway (before either client ships)

- [x] #43 deployed and green (third try, after the Cloudflare degradation); live `5dae33b6a`.
- [x] Provider parity, Litecoin discovery and blue-alias checks passed against `5dae33b6a`.
- [ ] `GET /api/v1/hive/account-info/<dotted name>` returns 200 from the gateway (`x-kk-served-by` not green).
- [x] Warm portfolio request answered in 6.8 s end to end (portfolio 6.5 s, login 0.04 s); the 14.8 s did not recur. Watch `portfolio_timing` / Server-Timing if it does.

**Nothing value-moving without owner approval:** owner/active rotations, swaps, sends.
