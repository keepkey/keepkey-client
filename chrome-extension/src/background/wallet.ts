import { SIGNING_TIMEOUT_MS } from '../signingTimeouts';
/**
 * Direct keepkey-vault-sdk wallet wrapper.
 * Replaces Pioneer SDK for signing, address derivation, and pubkey management.
 */
import { KeepKeySdk } from 'keepkey-vault-sdk';
import { v4 as uuidv4 } from 'uuid';
import { getDefaultPaths, type PathConfig } from './chainConfig';
import { applyDeviceTimeouts } from './vaultTimeouts';
import { normalizePubkeyRows } from './utxoDerive';
import { readFromVault, isVaultLockedError, type VaultConnectionState } from './vaultDeviceAccess';
import { keepKeyApiKeyStorage, pubkeyStorage, vaultClientIdStorage } from '@extension/storage';

const TAG = ' | wallet | ';
const PROBE_TIMEOUT_MS = 5000;

export interface WalletState extends VaultConnectionState {
  sdk: any; // KeepKeySdk instance
  pubkeys: any[];
  paths: PathConfig[];
  deviceInfo: { label: string; model: string; deviceId: string; features?: any } | null;
  initialized: boolean;
  deviceConnected: boolean;
}

const state: WalletState = {
  sdk: null,
  pubkeys: [],
  paths: [],
  deviceInfo: null,
  initialized: false,
  deviceConnected: false,
  vaultReachable: false,
  paired: false,
  devicePresent: false,
  deviceLocked: false,
};

const VAULT_BASE_URL = 'http://localhost:1646';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Result of checking whether we can talk to the vault and whether our saved
 * API key is still good — decided WITHOUT letting the SDK auto-pair.
 *   - 'valid':       key works; hand it to the SDK so create() skips pairing.
 *   - 'invalid':     vault is up and explicitly rejected the key (paired:false
 *                    / 401 / 403), OR we have no key. The only case where a
 *                    fresh pairing prompt is warranted.
 *   - 'unreachable': vault down / transient blip / inconclusive. NEVER pair,
 *                    NEVER wipe the key — run view-only and let the health poll
 *                    re-init when the vault returns.
 */
type VaultAuthStatus = 'valid' | 'invalid' | 'unreachable';

/**
 * Gate the SDK's auto-pair behind our own retry-aware reachability + key check.
 *
 * Why this exists: KeepKeySdk.create() validates a supplied key with a single
 * GET that returns false on ANY error (timeout, vault-busy at service-worker
 * cold start) and then immediately pairs — surfacing a device approval prompt
 * for what was only a transient blip. Repeated across the worker's frequent
 * restarts, that's the "I have to approve a new key every time" churn. Here we
 * retry, and crucially distinguish an explicit rejection (re-pair warranted)
 * from a transient failure (retry later, key is probably fine).
 */
async function probeVaultAuth(apiKey?: string): Promise<VaultAuthStatus> {
  const tag = TAG + ' | probeVaultAuth | ';
  const RETRIES = 3;

  let reachable = false;
  for (let i = 0; i < RETRIES; i++) {
    try {
      const resp = await fetch(`${VAULT_BASE_URL}/api/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(4000),
      });
      if (resp.ok) {
        recordVaultHealth(await resp.json().catch(() => ({})));
        reachable = true;
        break;
      }
    } catch {
      /* retry */
    }
    await delay(400 * (i + 1));
  }
  if (!reachable) {
    markVaultUnreachable();
    console.warn(tag, 'Vault not reachable after retries — staying view-only');
    return 'unreachable';
  }

  // Reachable but no saved key → must pair.
  if (!apiKey) {
    state.paired = false;
    return 'invalid';
  }

  // Validate the saved key. An explicit reject means re-pair; a transient error
  // means retry later — it must NOT escalate to a pairing prompt.
  for (let i = 0; i < RETRIES; i++) {
    try {
      const resp = await fetch(`${VAULT_BASE_URL}/auth/pair`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}) as any);
        state.paired = data?.paired === true;
        return state.paired ? 'valid' : 'invalid';
      }
      if (resp.status === 401 || resp.status === 403) {
        state.paired = false;
        return 'invalid';
      }
      // 5xx / other: transient — retry
    } catch {
      /* network blip — retry */
    }
    await delay(400 * (i + 1));
  }

  // Health was OK but we never got a definitive auth verdict. Treat as
  // unreachable (view-only + retry) rather than forcing a pairing prompt.
  console.warn(tag, 'Key validation inconclusive — staying view-only, will retry');
  return 'unreachable';
}

const SERVICE_NAME = 'KeepKey Browser Extension';
const SERVICE_IMAGE_URL = 'https://pioneers.dev/coins/keepkey.png';

/** This install's pairing clientId: generated once, then kept in extension storage. */
async function getPairingClientId(): Promise<string> {
  const existing = await vaultClientIdStorage.get();
  if (existing) return existing;
  const id = uuidv4();
  await vaultClientIdStorage.set(id);
  return id;
}

/**
 * Ask KeepKey Desktop for a key (the user approves in Desktop). We pair here
 * instead of letting KeepKeySdk.create() do it because the SDK sends no
 * clientId: without one, Desktop mints a new key on every re-pair. With the
 * stable clientId it hands back this install's existing pairing.
 */
async function pairWithVault(): Promise<string> {
  const resp = await fetch(`${VAULT_BASE_URL}/auth/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: SERVICE_NAME,
      url: '',
      imageUrl: SERVICE_IMAGE_URL,
      clientId: await getPairingClientId(),
    }),
    signal: AbortSignal.timeout(SIGNING_TIMEOUT_MS),
  });
  if (!resp.ok) {
    throw Object.assign(new Error(`Pairing failed: ${await resp.text().catch(() => '')}`), { status: resp.status });
  }
  const data = await resp.json().catch(() => ({}) as any);
  if (typeof data?.apiKey !== 'string' || !data.apiKey) throw new Error('Pairing response missing apiKey');
  return data.apiKey;
}

/**
 * The SDK re-pairs on ANY 403, without a clientId. Desktop also answers 403
 * when the user rejects a signature or a feature is off, so each refusal put
 * up a pairing prompt and swapped in a new, unsaved key. Replace the SDK's
 * re-pair so it only runs when Desktop actually rejects the key, and then
 * through pairWithVault. A refusal keeps its 403.
 *
 * Known gap: KeepKeySdk.create() can still pair without a clientId if its own
 * key check hits a network blip right after probeVaultAuth passed. The client
 * does not exist before create() returns, so that call cannot be patched.
 */
function guardSdkRePair(sdk: any): boolean {
  const client = sdk?.getClient?.();
  if (!client || typeof client.getApiKey !== 'function' || typeof client.setApiKey !== 'function') return false;
  let inFlight: Promise<boolean> | null = null;
  client.tryRePair = () => {
    inFlight ??= rePairIfKeyRejected(client).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  return true;
}

async function rePairIfKeyRejected(client: any): Promise<boolean> {
  if ((await probeVaultAuth(client.getApiKey() || undefined)) !== 'invalid') return false;
  try {
    const key = await pairWithVault();
    client.setApiKey(key);
    await keepKeyApiKeyStorage.saveApiKey(key);
    state.paired = true;
    return true;
  } catch (e) {
    console.warn(TAG, 'Re-pair failed:', (e as Error)?.message || e);
    return false;
  }
}

/**
 * Populate state from the pubkey cache when the vault is unreachable, so the
 * dashboard keeps showing last-good data instead of an error while the 5s
 * health poll waits for the vault to return. No SDK is created — signing stays
 * unavailable until a later init succeeds against a reachable vault.
 */
async function hydrateViewOnly(): Promise<void> {
  state.deviceConnected = false;
  if (state.paths.length === 0) state.paths = getDefaultPaths();
  try {
    const cached = await pubkeyStorage.loadPubkeys();
    if (cached?.pubkeys?.length) {
      state.pubkeys = cached.pubkeys;
      if (cached.deviceInfo) {
        const di = cached.deviceInfo;
        state.deviceInfo = {
          label: di.label,
          model: di.model ?? 'KeepKey',
          deviceId: di.deviceId ?? 'unknown',
          features: di.features,
        };
      }
    }
  } catch {
    /* ignore — nothing cached yet */
  }
  state.initialized = state.pubkeys.length > 0;
}

/**
 * Probe the device via getFeatures(). Updates state.deviceConnected and state.deviceInfo.
 * Returns true if the device is reachable, false otherwise.
 */
export async function probeDevice(): Promise<boolean> {
  const tag = TAG + ' | probeDevice | ';
  if (!state.sdk) return false;
  try {
    // Short timeout: the vault queues this behind any pending device prompt,
    // and init blocks on it. On a miss we run view-only from cache and the
    // health poll upgrades later — far better than the SDK's 30s default.
    const features = await state.sdk.getClient().post('/system/info/get-features', {}, PROBE_TIMEOUT_MS);
    state.deviceInfo = {
      label: features.label || 'KeepKey',
      model: features.model || 'KeepKey',
      deviceId: features.device_id || 'unknown',
      features,
    };
    state.deviceConnected = true;
    state.devicePresent = true;
    state.vaultReachable = true;
    state.deviceLocked =
      !!(features.pin_protection ?? features.pinProtection) && !(features.pin_cached ?? features.pinCached);
    console.log(tag, 'Device present:', state.deviceInfo.label);
    return true;
  } catch (e) {
    if (isVaultLockedError(e)) {
      state.vaultReachable = true;
      state.deviceLocked = true;
      return state.deviceConnected;
    }
    state.deviceConnected = false;
    state.devicePresent = false;
    console.warn(tag, 'Device not reachable:', (e as Error)?.message || e);
    return false;
  }
}

/**
 * Initialize the vault SDK, probe for device, and load pubkeys (from device or cache).
 *
 * View-only mode: if the device is not connected but cached pubkeys exist, init still
 * succeeds. Signing will fail later until the device is reconnected.
 */
let initInFlight: Promise<WalletState> | null = null;

// ponytail: in memory, so a service-worker restart asks once more.
let pairDeclined = false;
export const wasPairingDeclined = () => pairDeclined;

export function init(): Promise<WalletState> {
  // Single-flight: collapse concurrent/rapid init calls into ONE SDK creation.
  // The boot timer, the 5s health-poll retry, and ON_START from the side panel
  // (Connect + refresh) all call onStart()→init() and can overlap. Without this
  // guard each caller POSTs /auth/pair and the second collides with the first's
  // still-pending request → "A pairing request is already pending", which
  // surfaced as an errored icon the user fixed by mashing refresh — spawning yet
  // more pair attempts. One in-flight init serializes them.
  if (initInFlight) return initInFlight;
  initInFlight = doInit().finally(() => {
    initInFlight = null;
  });
  return initInFlight;
}

async function doInit(): Promise<WalletState> {
  const tag = TAG + ' | init | ';
  try {
    console.log(tag, 'Initializing wallet...');

    // Load cached API key
    const savedApiKey = (await keepKeyApiKeyStorage.getApiKey()) || undefined;
    console.log(tag, 'Saved API key:', savedApiKey ? 'found' : 'none');

    // Decide reachability + key validity ourselves, with retries, BEFORE the SDK
    // can auto-pair. This is what keeps a transient vault blip from turning into
    // a device approval prompt.
    const authStatus = await probeVaultAuth(savedApiKey);
    if (authStatus === 'unreachable') {
      if (state.sdk && state.initialized) {
        console.warn(tag, 'Vault blip during re-init — keeping existing live state');
        return state;
      }
      console.warn(tag, 'Vault unreachable — running view-only from cache, will retry on next poll');
      await hydrateViewOnly();
      return state;
    }

    // Only drop the saved key when the vault is up AND explicitly rejected it —
    // the sole case where a fresh pairing is genuinely required.
    let keyForSdk = savedApiKey;
    if (authStatus === 'invalid') {
      if (savedApiKey) {
        console.warn(tag, 'Vault rejected saved key — clearing it so we pair once');
        try {
          await keepKeyApiKeyStorage.saveApiKey('');
        } catch {
          /* ignore */
        }
      }
      // Pair ourselves with the stable clientId; the SDK then gets a valid key
      // and skips its own pairing. No device needed.
      keyForSdk = await pairWithVault();
    }

    // Create SDK instance (pairs with vault on localhost:1646 only when keyForSdk
    // is undefined — i.e. no key or a vault-rejected key; no device needed).
    let sdk: Awaited<ReturnType<typeof KeepKeySdk.create>>;
    try {
      sdk = await KeepKeySdk.create({
        apiKey: keyForSdk,
        baseUrl: VAULT_BASE_URL,
        serviceName: SERVICE_NAME,
        serviceImageUrl: SERVICE_IMAGE_URL,
      });
    } catch (e) {
      // The user said no (or let the prompt expire): background retries must not ask again.
      if (/pairing (rejected|request timed out)/i.test((e as Error)?.message || String(e))) pairDeclined = true;
      throw e;
    }
    pairDeclined = false;

    // Sign routes default to the SDK's 30s deadline; give them device time.
    if (!applyDeviceTimeouts(sdk)) {
      console.warn(tag, 'Could not extend vault signing timeout; device signatures abort after 30s');
    }
    if (!guardSdkRePair(sdk)) {
      console.warn(tag, 'Could not guard SDK re-pair; a refused request may prompt to pair');
    }
    state.sdk = sdk;
    state.paired = true;
    state.vaultReachable = true;

    // Save new API key if it changed
    const newApiKey = sdk.getClient?.()?.getApiKey?.() || savedApiKey;
    if (newApiKey && newApiKey !== savedApiKey) {
      console.log(tag, 'Saving new API key');
      await keepKeyApiKeyStorage.saveApiKey(newApiKey);
    }

    // Probe device presence. If absent, fall back to cached device info.
    const deviceReachable = await probeDevice();
    if (!deviceReachable) {
      try {
        const cached = await pubkeyStorage.loadPubkeys();
        if (cached?.deviceInfo) {
          const di = cached.deviceInfo;
          state.deviceInfo = {
            label: di.label,
            model: di.model ?? 'KeepKey',
            deviceId: di.deviceId ?? 'unknown',
            features: di.features,
          };
          console.log(tag, 'Using cached device info:', di.label);
        }
      } catch {
        // ignore
      }
      if (!state.deviceInfo) {
        state.deviceInfo = { label: 'KeepKey', model: 'KeepKey', deviceId: 'unknown' };
      }
    } else {
      // Device is reachable — validate that any cached pubkeys match this
      // specific device. Service worker restarts and hot-swaps can both
      // leave the pubkey cache pointing at a previously-connected device;
      // reusing it would surface the wrong addresses and stale balances.
      try {
        const cached = await pubkeyStorage.loadPubkeys();
        const cachedId = cached?.deviceInfo?.deviceId;
        const currentId = state.deviceInfo?.deviceId;
        if (cachedId && currentId && cachedId !== 'unknown' && cachedId !== currentId) {
          console.warn(tag, `Device changed: cache=${cachedId} → probed=${currentId}. Invalidating cache.`);
          await pubkeyStorage.clearPubkeys();
        }
      } catch (e) {
        console.warn(tag, 'Cache validation failed:', (e as Error)?.message || e);
      }
    }

    // Set up paths
    state.paths = getDefaultPaths();

    // Fetch pubkeys (device if reachable, otherwise cache)
    await fetchPubkeys();

    // Initialized if we have pubkeys — regardless of whether they came from device or cache
    state.initialized = state.pubkeys.length > 0;
    if (state.initialized) {
      const mode = state.deviceConnected ? '' : ' (view-only)';
      console.log(tag, `Wallet initialized${mode} with ${state.pubkeys.length} pubkeys`);
    } else {
      console.warn(tag, 'Wallet init completed but no pubkeys available (no device and no cache)');
    }

    return state;
  } catch (e) {
    console.error(tag, 'Init failed:', e);
    throw e;
  }
}

/**
 * Load pubkeys from storage (if cache enabled and entries exist).
 */
async function loadCachedPubkeys(): Promise<any[]> {
  const tag = TAG + ' | loadCachedPubkeys | ';
  try {
    const cacheEnabled = await pubkeyStorage.isCacheEnabled();
    if (!cacheEnabled) return [];
    const cached = await pubkeyStorage.loadPubkeys();
    if (cached?.pubkeys?.length) {
      console.log(tag, 'Loaded', cached.pubkeys.length, 'cached pubkeys');
      return cached.pubkeys;
    }
  } catch (e) {
    console.warn(tag, 'Could not load cached pubkeys:', e);
  }
  return [];
}

/**
 * Fetch pubkeys. Uses device if connected, falls back to cache otherwise.
 * Never throws on missing device — only throws if we have neither device nor cache.
 */
async function fetchPubkeys(foreground = false): Promise<void> {
  const tag = TAG + ' | fetchPubkeys | ';
  const cachedPubkeys = normalizePubkeyRows(await loadCachedPubkeys()); // caches written before the fix lack script_type

  // No device: use cache directly, no device call
  if (!state.deviceConnected && !foreground) {
    if (cachedPubkeys.length > 0) {
      console.log(tag, 'No device — running view-only with', cachedPubkeys.length, 'cached pubkeys');
      state.pubkeys = cachedPubkeys;
      return;
    }
    console.warn(tag, 'No device and no cached pubkeys — wallet has nothing to serve');
    state.pubkeys = [];
    return;
  }

  // Device connected: query it
  const batchPaths = state.paths.map(p => ({
    address_n: p.addressNList,
    script_type: p.script_type,
    coin: p.symbol || undefined,
    type: p.type as 'xpub' | 'address',
    networks: p.networks,
    note: p.note,
  }));

  try {
    console.log(tag, 'Requesting', batchPaths.length, 'pubkeys from device...');
    const result = await readFromVault(state.sdk, '/api/pubkeys/batch', { paths: batchPaths }, foreground);
    console.log(tag, 'Got', result.pubkeys?.length, 'pubkeys from Vault');

    if (result.pubkeys && result.pubkeys.length > 0) {
      // Enrich pubkeys with accountIndex from path configs (SDK may strip unknown fields)
      for (const pk of result.pubkeys) {
        if (pk.accountIndex !== undefined) continue; // already set
        const matchingPath = state.paths.find(p => p.note === pk.note);
        if (matchingPath?.accountIndex !== undefined) {
          pk.accountIndex = matchingPath.accountIndex;
        }
      }
      // Preserve dynamically-added pubkeys (e.g. Solana) that aren't part of the batch
      const batchNotes = new Set(state.paths.map(p => p.note));
      const dynamicPubkeys = state.pubkeys.filter(pk => !batchNotes.has(pk.note));
      state.pubkeys = [...normalizePubkeyRows(result.pubkeys), ...dynamicPubkeys];

      // Save to cache
      if (state.deviceInfo) {
        try {
          await pubkeyStorage.savePubkeys(state.pubkeys, state.deviceInfo);
          console.log(tag, 'Cached', state.pubkeys.length, 'pubkeys');
        } catch (e) {
          console.warn(tag, 'Failed to cache pubkeys:', e);
        }
      }
    } else if (cachedPubkeys.length > 0) {
      console.log(tag, 'Device returned empty — using cached pubkeys');
      state.pubkeys = cachedPubkeys;
    }
  } catch (e) {
    if (isVaultLockedError(e)) {
      state.vaultReachable = true;
      state.deviceLocked = true;
      state.pubkeys = cachedPubkeys;
      if (foreground) throw e;
      return; // A cache miss while locked is still an online, paired Vault.
    }
    console.error(tag, 'Error fetching pubkeys from device:', e);
    state.deviceConnected = false;

    // Auth errors mean the vault's pairing with this extension is broken
    // (e.g. user re-paired with a different device, or vault rotated the
    // key). Silently falling back to cached pubkeys from the *previous*
    // device would mask the re-pair requirement — the user would see
    // stale addresses with no explanation. Throw so the sidebar can
    // prompt re-pair and the cached pubkeys are only used when we've
    // chosen view-only mode, not when auth is rejecting us.
    if (isAuthError(e)) {
      console.warn(tag, 'Auth error from vault — clearing stale API key and failing fast');
      try {
        await keepKeyApiKeyStorage.saveApiKey('');
      } catch {
        /* ignore */
      }
      throw new Error('Vault auth failed. Your KeepKey needs to be re-paired with the extension.');
    }

    // Non-auth failure (network blip, device busy, etc.) — view-only via
    // cache is acceptable. We keep deviceConnected=false so signing paths
    // will re-probe.
    if (cachedPubkeys.length > 0) {
      console.warn(tag, 'Falling back to', cachedPubkeys.length, 'cached pubkeys (view-only)');
      state.pubkeys = cachedPubkeys;
      return;
    }
    throw e;
  }
}

/**
 * Heuristic for "the vault rejected our credentials." Covers the
 * error shapes we've seen from the vault-sdk client: HTTP 401 wrapped
 * in a fetch error, plus bare messages that include those substrings.
 * Conservative — misclassifying a non-auth failure as auth would just
 * wipe the API key and force re-pairing, which is recoverable; the
 * opposite direction (missing a real auth error and silently serving
 * stale pubkeys) is the bug we're fixing.
 */
function isAuthError(e: unknown): boolean {
  // Prefer the structured status (SdkError carries one) — it's unambiguous.
  const status = (e as any)?.status;
  if (status === 401 || status === 403) return true;
  // Fall back to message matching, but NOT on a bare 'auth' substring: that
  // matched "authenticating", "authorization pending", proxy/middleware noise,
  // etc., and a false positive here WIPES the saved key and forces a re-pair.
  const msg = ((e as Error)?.message || String(e)).toLowerCase();
  return (
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('unauthorized') ||
    msg.includes('invalid api key') ||
    msg.includes('invalid or expired api key') ||
    msg.includes('not paired') ||
    msg.includes('re-pair')
  );
}

/**
 * Get the SDK instance, re-initializing if needed.
 */
export function getSdk(): any {
  if (!state.sdk) {
    throw new Error('Wallet not initialized. Call wallet.init() first.');
  }
  return state.sdk;
}

/**
 * Get pubkeys, optionally filtered by network.
 */
export function getPubkeys(networkId?: string): any[] {
  if (!networkId) return state.pubkeys;
  return state.pubkeys.filter((pk: any) => pk.networks && pk.networks.includes(networkId));
}

/**
 * Get the first address for a given network.
 */
export function getAddressForNetwork(networkId: string): string | undefined {
  const pks = getPubkeys(networkId);
  return pks.length > 0 ? pks[0].address : undefined;
}

/**
 * Get paths, optionally add new ones.
 */
export function getPaths(): PathConfig[] {
  return state.paths;
}

export function addPath(path: PathConfig): void {
  state.paths.push(path);
}

/**
 * Remove a path (and its corresponding pubkey) by matching note.
 * Counterpart to addPath so callers that remove accounts from storage
 * can also clear the runtime signer state — otherwise the wallet keeps
 * signing against a path that no longer appears in the UI.
 * Persists the updated pubkey list if a device is known.
 */
export async function removePathByNote(note: string): Promise<void> {
  const tag = TAG + ' | removePathByNote | ';
  const beforePaths = state.paths.length;
  const beforePubkeys = state.pubkeys.length;
  state.paths = state.paths.filter(p => p.note !== note);
  state.pubkeys = state.pubkeys.filter((pk: any) => pk.note !== note);
  console.log(
    tag,
    `Removed ${beforePaths - state.paths.length} paths and ${beforePubkeys - state.pubkeys.length} pubkeys for note: ${note}`,
  );
  if (state.deviceInfo) {
    try {
      await pubkeyStorage.savePubkeys(state.pubkeys, state.deviceInfo);
    } catch (e) {
      console.warn(tag, 'Failed to persist pubkeys after removal:', e);
    }
  }
}

/**
 * Append a pubkey entry to state and persist to cache. Used for addresses
 * derived outside of the batch xpub flow (e.g. Solana via solanaGetAddress).
 * Replaces any existing entry with the same `note`.
 */
export async function addPubkey(pubkey: any): Promise<void> {
  const tag = TAG + ' | addPubkey | ';
  // Dedupe by note
  const existingIdx = state.pubkeys.findIndex(pk => pk.note === pubkey.note);
  if (existingIdx >= 0) {
    state.pubkeys[existingIdx] = pubkey;
  } else {
    state.pubkeys.push(pubkey);
  }

  if (state.deviceInfo) {
    try {
      await pubkeyStorage.savePubkeys(state.pubkeys, state.deviceInfo);
      console.log(tag, 'Persisted pubkey:', pubkey.note);
    } catch (e) {
      console.warn(tag, 'Failed to persist pubkey:', e);
    }
  }
}

/**
 * Re-fetch pubkeys (e.g., after adding a new path). Re-probes the device
 * first if we were in view-only mode, so hot-plugging transparently upgrades.
 */
export async function refreshPubkeys(foreground = false): Promise<any[]> {
  if (!state.deviceConnected) {
    await probeDevice();
  }
  await fetchPubkeys(foreground);
  state.initialized = state.pubkeys.length > 0;
  return state.pubkeys;
}

/**
 * Check if the wallet is initialized and has a working SDK connection.
 * Returns true in view-only mode (cached pubkeys, no device) as well.
 */
export function isInitialized(): boolean {
  return state.initialized && !!state.sdk;
}

/**
 * Whether a KeepKey device is currently reachable.
 * Tracks the most recent device probe — call probeDevice() to refresh.
 */
export function isDeviceConnected(): boolean {
  return state.deviceConnected;
}

/**
 * Guard for signing handlers. Re-probes the device, and throws with a
 * user-facing message if it's not available.
 */
export async function requireDevice(): Promise<void> {
  if (state.deviceConnected) return;
  const ok = await probeDevice();
  if (!ok) {
    throw new Error('KeepKey device not connected. Plug in your device and try again.');
  }
}

/**
 * Called when the vault reports a device has become reachable. Re-probes the
 * device and, if successful, re-fetches pubkeys so subsequent signing works.
 * Returns true if the wallet transitioned from view-only → live.
 */
export async function refreshFromDevice(): Promise<boolean> {
  if (state.deviceConnected) return false; // already live
  const ok = await probeDevice();
  if (!ok) return false;
  await fetchPubkeys();
  state.initialized = state.pubkeys.length > 0;
  return true;
}

/**
 * Get device info.
 */
export function getDeviceInfo() {
  return state.deviceInfo;
}

/**
 * Current device id, or null if unknown. Used by background polling to
 * detect device hot-swaps without duplicating the probe logic.
 */
export function getDeviceId(): string | null {
  const id = state.deviceInfo?.deviceId;
  return id && id !== 'unknown' ? id : null;
}

/**
 * Tear down everything keyed to the previously-connected device so the
 * next `refreshPubkeys()` / `fetchPubkeys()` starts clean:
 *   - in-memory pubkeys (cleared)
 *   - paths retained as account configuration; defaults if none were loaded
 *   - persisted pubkey cache (wiped)
 *   - `deviceConnected` flag (forces re-probe on next call)
 *
 * We intentionally keep `state.sdk` alive — the vault REST client can
 * happily serve the new device once pubkeys are re-fetched — and we
 * keep `state.deviceInfo` populated with the freshly-probed device's
 * info (passed in by the caller) so UI can show the new label
 * immediately without waiting for the re-fetch to finish.
 */
export async function handleDeviceSwitch(newDeviceInfo: WalletState['deviceInfo']): Promise<void> {
  const tag = TAG + ' | handleDeviceSwitch | ';
  console.warn(tag, 'Device switch detected — clearing caches');
  state.pubkeys = [];
  // Derivation choices belong to the extension's account settings, not a seed.
  // Preserve selected account indices while discarding every derived value.
  if (state.paths.length === 0) state.paths = getDefaultPaths();
  state.deviceInfo = newDeviceInfo;
  state.deviceConnected = false;
  state.initialized = false;
  try {
    await pubkeyStorage.clearPubkeys();
  } catch (e) {
    console.warn(tag, 'Failed to clear pubkey storage:', e);
  }
}

/**
 * Get the full wallet state (for backward compat with APP references).
 */
export function getState(): WalletState {
  return state;
}

/** POST a signing request to the vault with the signing timeout (see SIGNING_TIMEOUT_MS). */
export function signViaVault<T = any>(path: string, body: unknown): Promise<T> {
  return state.sdk.getClient().post(path, body, SIGNING_TIMEOUT_MS);
}

/** No credentials or wallet addresses are exposed in connection status. */
export function getConnectionState(): VaultConnectionState {
  return {
    vaultReachable: state.vaultReachable,
    paired: state.paired,
    devicePresent: state.devicePresent,
    deviceLocked: state.deviceLocked,
  };
}

export function recordVaultHealth(health: any): void {
  state.vaultReachable = true;
  if (typeof health?.device_connected === 'boolean') {
    state.devicePresent = health.device_connected;
    if (!health.device_connected) state.deviceConnected = false;
  }
  if (typeof health?.device_locked === 'boolean') state.deviceLocked = health.device_locked;
  if (!state.devicePresent) state.deviceLocked = false;
  // Presence alone does not verify wallet identity; only the features probe
  // may promote deviceConnected after an outage or hot-swap.
}

export function markVaultUnreachable(): void {
  state.vaultReachable = false;
  state.devicePresent = false;
  state.deviceConnected = false;
  state.deviceLocked = false;
  // Pairing is a persisted relationship; an outage does not revoke it.
}
