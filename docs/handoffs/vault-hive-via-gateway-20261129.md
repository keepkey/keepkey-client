# Handoff → keepkey-vault: route every Hive call through keepkey-gateway

**From:** keepkey-client PR audit, 2026-11-29
**For:** the vault agent reworking all vault API calls to go through the gateway
**Rule:** the vault makes **no** direct calls to Hive API nodes. Every Hive read and
broadcast goes to `getPioneerApiBase()` (`https://api.keepkey.info` = keepkey-gateway).

**Code this is aligned with:**
- keepkey-client PR stack #180→#184, head `2d8a6fa` (#184 `feat/hive-browser-posting-key`)
- keepkey-vault sktbrd PRs, all base `develop`: #749 `feat/hive-bring-account` `8351290e`,
  #753 `feat/hive-magi-swaps-vault` `985c86f3`, #754 `feat/hive-browser-posting-key` `82f49163`
  (#754 contains #753 and #749)
- keepkey-gateway `origin/master` `fd12513` (Hive service: `container/src/hive.ts`, routes: `container/src/http.ts`)

---

## 0. Update 2026-11-29: the gateway side is BitHighlander/keepkey-gateway#30

#30 supersedes §4 (G1/G2) and changes §3.2–§3.5. It is not merged yet, and merging
deploys it. Use these routes instead of the ones below:

| Need | §3 said | Use (#30) |
|---|---|---|
| Account by name (§3.2, G1) | `account-by-name/{name}` → `found` | `GET /api/v1/hive/account-info/{name}` → `{success, exists:false}` or `{success, exists:true, account:{name, owner, active, posting, memo_key, json_metadata, posting_json_metadata, balance, hbd_balance, pending_claimed_accounts}}`. Uncached, so the re-read after the posting-authority broadcast is fresh without `forceRefresh`. |
| Creation fee (§3.3) | `sponsor-info.creationFee`, falling back to a hardcoded default (503 when no sponsor is configured) | `GET /api/v1/hive/chain-properties` → `{success, accountCreationFee}`. Throw on failure; don't fall back to a constant. |
| Magi account exists (§3.4) | `username-available` reason text | `GET /api/v1/hive/account-info/{name}` → `exists` |
| Magi RC (§3.5, G2) | pubkey lookup + new `rcLastUpdate` + regen in the vault | `GET /api/v1/hive/rc/{account}` → `{success, account, currentMana, maxRc}`, regeneration already applied. Delete `regeneratedMana` from the vault. |
| Magi's own servers (§1 "out of scope") | flagged | The owner asked for these to go through the gateway too. Set the SDK config to `indexerUrl: ${base}/api/v1/magi/indexer`, `gqlUrls: [${base}/api/v1/magi]` (gqlUrl too), and `mappingBotUrl: ${base}/api/v1/magi/btc-mapping`. Pass a `balances` provider backed by `account/{pubkey}` or `account-info/{name}`; the SDK default calls api.hive.blog. Replace `magi-ledger.ts`'s GraphQL with `GET /api/v1/magi/balance/{account}`, `/deposit/{txid}` and `/withdrawals/{account}`. The gateway passes only the SDK 0.0.3 `getAccountRC` and `simulateContractCalls` queries, byte for byte, so bumping the SDK means updating the gateway. |

§3.1 (broadcast through `broadcast-ops`, send once, "duplicate" = success, delete
`findHiveTransaction`) and §3.6 (keep the client contract; a gateway failure is non-2xx,
never `found:false`) stand as written.

Add these to §5's grep: `vsc\.eco|milohpr|okinoko|techcoderx`. Also add a test asserting that the
SDK config handed to `createMagi` has no host other than `pioneerBase`, because the SDK's defaults
live in node_modules where the grep can't see them.

Merge order becomes: #30 deployed → vault rework → client #184.

Not covered here: the other review findings requested on #749, #750, #753, #754 and #755
(device-unconfirmed keys, the shortened address in the device sketch, posting-authority
consent, pairing warnings chosen from the claimed URL, the firmware-hash gate, and the
`hive:sopadevs` referral). They block those PRs independently. See each PR's review.

## 1. Findings

### Client: already compliant, no change needed

Every Hive chain call in keepkey-client #184 goes to `https://api.keepkey.info/api/v1/hive/*`
(`account/{pubkey}`, `tx-params`, `broadcast`, `broadcast-ops`), and the price goes to
`/api/v1/market/info` via `pioneerFetch`. The only other Hive traffic is to the vault at
`localhost:1646`, and those vault routes are where nodes are called directly (below).

### Vault: direct Hive node calls added by #749 / #753 / #754

`upstream/develop` has **no** direct Hive node calls today. These PRs add the first ones:

| File (added by) | Direct call | Used by |
|---|---|---|
| `src/bun/hive-chain.ts` (#749) | `HIVE_API_NODES = [api.hive.blog, api.deathwing.me, api.openhive.network]`, `hiveRpc()` | `lookupHiveAccount(name)` → `condenser_api.get_accounts`; `hiveAccountCreationFee()` → `condenser_api.get_chain_properties` |
| `src/bun/txbuilder/hive-broadcast.ts` (#753) | **second** list `[api.hive.blog, api.deathwing.me, anyx.io]`, `hiveRpc()` | `broadcastSignedHiveTx()` → `condenser_api.broadcast_transaction`; `findHiveTransaction()` → `transaction_status_api.find_transaction` |
| `src/bun/swap/magi-sdk.ts` (#753) | `hiveRpc` from `hive-broadcast.ts` | `hiveRcReader.currentMana` → `rc_api.find_rc_accounts`; `createHiveAccountExists` → `condenser_api.get_accounts` |

Call sites that reach those:

- `src/bun/index.ts` (#749): `lookupHiveAccount(name)` (self-serve / bring-account) and the
  `hiveAccountCreationFee` RPC (`HiveSelfServe.tsx`).
- `src/bun/rest-api.ts` (#754):
  - `GET /hive/account-authorities` → `lookupHiveAccount`
  - `POST /hive/posting-authority` → `lookupHiveAccount` (pre-check, and the re-read after broadcast)
- `src/bun/swap/magi-runtime.ts` (#753): both swap broadcasts → `broadcastSignedHiveTx`.

Already correct, keep as is: `/hive/posting-authority`'s own `tx-params` + `broadcast-ops`
(rest-api.ts, #754), and magi-runtime's `hive/account/{pubkey}` + `hive/tx-params`.

Out of scope, but flag it to the owner: `swap/magi-ledger.ts` calls Magi's own GraphQL hosts
(`MAINNET_CONFIG.gqlUrls`). That is not a Hive node, and it is a separate third-party dependency.

## 2. Gateway contract the vault can use today

All Hive routes are **unkeyed**: `http.ts` handles them before `authenticated()`. Sending the
vault's registered query key is harmless. Errors come back as
`{ success:false, error:"<string>", code:"hive_error" }` with status 400 (validation) or 502
(node failure). Responses carry `x-kk-served-by: gateway`.

| Route | Request | Response |
|---|---|---|
| `GET /api/v1/hive/account/{STMpubkey}` | — | `{success, noAccount:true}` or `{success, account:{name, hive, hbd, hp, …, rcPercent, rcCurrent, rcMax, …}}` (8 s cache) |
| `GET /api/v1/hive/username-available/{name}` | — | `{success, available:true}` or `{success, available:false, reason}`; `reason === "Already registered"` means the account exists (other reasons mean an invalid name) |
| `GET /api/v1/hive/tx-params` | — | `{success, refBlockNum, refBlockPrefix, expirationUnix, expirationIso, chainId, …}` |
| `GET /api/v1/hive/sponsor-info` | — | includes `creationFee` (witness-median `account_creation_fee`, e.g. `"3.000 HIVE"`); **503 when the sponsor is unconfigured** |
| `POST /api/v1/hive/broadcast-ops` | `{ref_block_num, ref_block_prefix, expiration (ISO), operations:[[name,{…}]] (1–10), signature (130 hex)}` | `{success, txid, blockNum, trxNum}`, using `broadcast_transaction_synchronous` |

`broadcast-ops` takes **any** operations, not only HIVE transfers. The comment at the top of
`hive-broadcast.ts` ("Pioneer's /hive/broadcast only rebuilds plain HIVE transfers") is right
about `/hive/broadcast` and wrong as a reason to bypass the gateway.

## 3. Vault changes

### 3.1 Broadcast → `POST /hive/broadcast-ops`

Replace the body of `broadcastSignedHiveTx` (`txbuilder/hive-broadcast.ts`). Keep
`assembleSignedHiveTx` and `hiveTxId` as they are: the signed header, the local txid and the
byte-check before broadcast are all correct.

```ts
export async function broadcastSignedHiveTx(tx: SignedHiveTx, txid: string, pioneerBase: string, fetchImpl: Fetch = fetch): Promise<{ txid: string }> {
	if (tx.signatures.length !== 1) throw new Error('Hive: gateway broadcast takes exactly one signature')
	const resp = await fetchImpl(`${pioneerBase}/api/v1/hive/broadcast-ops`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ ref_block_num: tx.ref_block_num, ref_block_prefix: tx.ref_block_prefix, expiration: tx.expiration, operations: tx.operations, signature: tx.signatures[0] }),
		signal: AbortSignal.timeout(30_000),
	})
	const data: any = await resp.json().catch(() => ({}))
	if (data?.success && data.txid) {
		if (data.txid !== txid) console.warn('[hive] gateway txid differs from local', data.txid, txid)
		return { txid }
	}
	const msg = String(data?.error?.message ?? data?.error ?? `HTTP ${resp.status}`)
	// The gateway's node failover can land the tx on node A and then get "duplicate" from node B.
	if (/duplicate transaction/i.test(msg)) return { txid }
	throw new HiveRpcError(msg, 'gateway')
}
```

Rules (this is a write):
- **Send once. Never resend automatically** on a timeout or an error. A lost reply may already
  have broadcast the tx. Surface the error together with the local `txid`.
- The gateway fails over across nodes on *any* error, RPC rejections included, so a chain
  rejection can arrive wrapped as `All Hive nodes failed: <node message>`. Match on the
  message text, not on the status code.
- Pass `pioneerBase` through from magi-runtime's `ctx.pioneerBase`, which already exists.

Delete `findHiveTransaction`: nothing calls it. If a status lookup is needed later, add a
gateway route first.

### 3.2 Account by name → new gateway route (gateway prerequisite G1)

`lookupHiveAccount(name)` needs the raw authorities (owner, active, posting, memo, metadata,
ACT count, balance). The gateway has no route for that, so add one (§4 G1). After that:

```ts
export async function lookupHiveAccount(name: string, pioneerBase: string, opts: { fresh?: boolean; fetchImpl?: Fetch } = {}): Promise<HiveAccountAuthorities | null> {
	if (!isValidHiveAccountName(name)) throw new Error('Invalid Hive account name')
	const q = opts.fresh ? '?forceRefresh=true' : ''
	const resp = await (opts.fetchImpl ?? fetch)(`${pioneerBase}/api/v1/hive/account-by-name/${encodeURIComponent(name)}${q}`, { signal: AbortSignal.timeout(15_000) })
	const data: any = await resp.json().catch(() => null)
	if (!resp.ok || !data?.success) throw new Error(`Hive account lookup failed: ${data?.error ?? resp.status}`)
	return data.found ? parseAccountAuthorities(data.account) : null
}
```

- `parseAccountAuthorities` stays unchanged. The gateway returns the same field names as `get_accounts`.
- `/hive/posting-authority` re-reads the account **after** its broadcast to confirm the change:
  that call must pass `fresh: true`, or the 8 s cache can return the old authority.
- Delete `hive-chain.ts`'s `HIVE_API_NODES` and `hiveRpc`.

### 3.3 Creation fee → `GET /hive/sponsor-info`

`hiveAccountCreationFee()`: read `creationFee` from `/hive/sponsor-info` and keep the existing
fallback to `DEFAULT_ACCOUNT_CREATION_FEE` on any failure, including the 503 when the sponsor is
unconfigured. No gateway change.

### 3.4 Magi account-exists → `GET /hive/username-available/{name}`

`createHiveAccountExists`: `exists = data.success && data.available === false && data.reason === 'Already registered'`.
Keep the existing cache and fail-closed (`false`) behaviour. Change the injectable `rpc` option
into an injectable `fetchImpl`.

### 3.5 Magi RC → `GET /hive/account/{pubkey}` (gateway prerequisite G2)

`hiveRcReader.currentMana(username)` regenerates mana from `last_update_time`. The gateway
account route returns `rcCurrent` and `rcMax` but **not** the last-update time, so add that
field (§4 G2). Then look the account up by the KeepKey's Hive pubkey, which the swap already has
(magi-runtime uses it for `hive/account`). Feed `{rc_manabar:{current_mana: rcCurrent, last_update_time: rcLastUpdate}, max_rc: rcMax}`
into the existing `regeneratedMana`. Check that `account.name === username`. Delete
`hiveRpc` and `HIVE_API_NODES` from `hive-broadcast.ts`.

### 3.6 Keep the client contract unchanged

keepkey-client #184 (`chrome-extension/src/background/chains/hiveBrowserKeyService.ts`)
depends on these exact shapes. Only the backend changes:

- `GET /hive/account-authorities?name=` → `{ found: boolean, account: {…, posting:{key_auths:[[pubkey, weight]], …}}, capabilities: { dedicatePosting: boolean, revokePosting: boolean } }`
- `POST /hive/posting-authority` body `{ account, change: 'dedicate'|'revoke', posting_key?, allow_drop_apps? }` → JSON; on error, a non-2xx status with `{ error }`
- `POST /system/cipher-key-value` body `{ key, value, iv, decrypt }` → `{ value }`

A gateway failure inside `/hive/account-authorities` must come back as a non-2xx status with
`{ error }`, **not** `{ found:false }`. Otherwise the client will treat an outage as "account
does not exist".

Small fix while you are in `rest-api.ts`: the `/hive/posting-authority` `tx-params` fetch does
`.then(r => r.json())` without checking `r.ok`. Check it, as magi-runtime does.

## 4. Gateway prerequisites (keepkey-gateway, PR to its default branch)

Both go in `container/src/hive.ts` (+ a route in `container/src/http.ts`, next to the other
Hive routes and **before** `authenticated()`, + `container/src/openapi.ts`). Use the existing
private `rpc()` and node list. Do not add a new node list.

- **G1 `GET /api/v1/hive/account-by-name/{name}[?forceRefresh=true]`.** Validate with
  `usernameReason`, then `condenser_api.get_accounts [[name]]`. Returns `{success:true, found:false}` or
  `{success:true, found:true, account:{name, owner, active, posting, memo_key, json_metadata, posting_json_metadata, pending_claimed_accounts, balance}}`,
  with `owner`/`active`/`posting` as raw `{weight_threshold, account_auths, key_auths}`. Cache
  through `this.cache.get` (namespace `hive_account_name`, 8 s fresh), and honour `forceRefresh` the way
  `account()` does. Rate limit: general bucket, same as the other Hive reads.
- **G2 `rcLastUpdate`.** In `account()`, add `rcLastUpdate: Number(rc?.rc_manabar?.last_update_time ?? 0)`
  next to `rcCurrent` / `rcMax`. This is additive, so existing clients are unaffected.

Ship G1 and G2 before the vault change. The vault has no fallback to direct nodes.

## 5. Verify

1. Direct node hosts are gone from vault source (tests excluded); this must print nothing:
   ```bash
   git grep -nE "api\.hive\.blog|deathwing|openhive|anyx\.io|arcange|condenser_api|rc_api|transaction_status_api" -- projects/keepkey-vault/src ':!**/__tests__/**' ':!*.test.ts'
   ```
2. Update the tests that inject `nodes` / `fetchImpl` for Hive RPC (`hive-broadcast`, magi
   runtime and SDK, hive onboarding, posting authority) so they fake the gateway routes above.
   Add cases for: a duplicate-transaction error → success with the local txid; a gateway error
   on `/hive/account-authorities` → non-2xx, not `found:false`; `fresh: true` on the re-read
   after the posting-authority broadcast.
3. Gateway spot checks (throwaway, no real accounts beyond a public one):
   ```bash
   API=https://api.keepkey.info
   curl -sS -D - "$API/api/v1/hive/account-by-name/hiveio" | grep -iE '^HTTP|x-kk-served-by'   # 200 gateway, found:true
   curl -sS "$API/api/v1/hive/username-available/hiveio"                                          # available:false, reason "Already registered"
   curl -sS -X POST "$API/api/v1/hive/broadcast-ops" -H 'content-type: application/json' \
     -d '{"operations":[],"signature":"00"}' -D - | grep -iE '^HTTP|x-kk-served-by'                # 400 gateway, nothing broadcast
   ```
4. In a running vault: open the self-serve / bring-account flow, then `GET /hive/account-authorities?name=<test account>`,
   and check that every outbound Hive request goes to `api.keepkey.info` (vault log, or a proxy).
   **Do not** broadcast posting-authority or swap transactions without owner approval: they are
   owner-key and value-moving operations.

## 6. Merge order

1. Gateway G1 + G2 (deployed).
2. Vault: this rework, landed on the #749 → #753 → #754 stack (or as fixups requested on those PRs).
3. keepkey-client #184 after vault #754. The client itself needs no change.
