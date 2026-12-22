// Offline integration of packaged KeepKey Client with an in-memory Chrome, Vault and wallet A/B.
// Reads only compiled worker and manifest. No browser tasks, network connections, or external libraries.
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { webcrypto, createHash } from 'node:crypto';
const dist = process.argv[2] || 'dist';
const worker = readFileSync(resolve(dist, 'background.iife.js'), 'utf8');
const manifest = JSON.parse(readFileSync(resolve(dist, 'manifest.json'), 'utf8'));
const sha256 = createHash('sha256').update(worker).digest('hex');
const reload = { type: 'RELOAD_ACTIVE_WALLET' };
const debug = process.argv.includes('--debug');
const auth = 'MOCK-ONLY';
const extId = 'abcdefghijklmnopabcdefghijklmnop';
const extension = 'chrome-extension://' + extId;
const panel = { id: extId, origin: extension, url: extension + '/side-panel/index.html' };
const invalid = [
  { id: extId, origin: 'https://example.invalid', url: 'https://example.invalid/', tab: { id: 3 } },
  { ...panel, id: 'other' },
  { ...panel, origin: 'https://example.invalid' },
  { ...panel, url: extension + '/popup/index.html' },
  { ...panel, url: panel.url + '/bad' },
  { id: extId, url: panel.url },
  { id: extId, origin: extension },
];
const H = 0x80000000;
const networkId = 'eip155:1';
const address = dev => '0x' + (dev === 'A' ? 'ab' : 'cd').repeat(20);
const devInfo = dev => ({ deviceId: dev, model: 'KeepKey', label: 'Synthetic ' + dev });
const keyRow = dev => ({
  note: 'ETH primary (default)',
  networks: [networkId, 'eip155:*'],
  address: address(dev),
  accountIndex: 0,
  addressNList: [H + 44, H + 60, H],
  type: 'address',
  curve: 'secp256k1',
});
const show = dev => ({
  type: 'SHOW_ADDRESS_ON_DEVICE',
  networkId,
  address: address(dev),
  accountIndex: 0,
  note: keyRow(dev).note,
});
const clear = { type: 'CLEAR_WALLET_STORAGE' };
const accountKeys = [
  'keepkey_client_pubkeys',
  'keepkey_client_device_info',
  'keepkey_client_last_paired',
  'keepkey-portfolio-cache',
  'keepkey-evm-address',
  'keepkey-asset-context',
];
// Keep the synthetic Solana address distinct from substrings of the TON address.
const extraAddress = dev => ({ solana: dev.repeat(43) + 's', tron: 'T' + dev.repeat(33), ton: 'UQ' + dev.repeat(46) });
const solAddress = (dev, index) => (index === 1 ? (dev === 'A' ? 'C' : 'D').repeat(44) : extraAddress(dev).solana);
const synthetic = dev => ({
  'keepkey-api-key': auth,
  keepkey_client_pubkeys: { deviceInfo: devInfo(dev), version: '1.0.0', pubkeys: [keyRow(dev)], timestamp: Date.now() },
  keepkey_client_device_info: devInfo(dev),
  keepkey_client_last_paired: Date.now(),
  'keepkey-asset-context': { networkId, caip: 'eip155:1/slip44:60', address: address(dev), pubkeys: [keyRow(dev)] },
  'keepkey-evm-address': address(dev),
  'keepkey-portfolio-cache': {
    fingerprint: address(dev),
    updatedAt: Date.now(),
    balances: [
      { address: address(dev), caip: 'eip155:1/slip44:60', networkId, balance: '42', valueUsd: '42', color: '#aaa' },
    ],
    hidden: [],
  },
  'keepkey-completed': [{ id: 'dummy', status: 'completed' }],
  'keepkey-custom-evm-networks': [{ networkId: 'eip155:99999' }],
  hiveConnectedOrigins: ['https://example.invalid'],
  ['hivePubkey:' + dev]: 'synthetic-hive',
  'masking-settings': { enableMetaMaskMasking: true },
  'keepkey-agent-control': false,
  'keepkey-testnet-settings': { showTestnets: true },
  'web3-provider': { networkId, chainId: 1, providerUrl: 'https://example.invalid' },
});
const pause = (ms = 15) => new Promise(r => setTimeout(r, ms));
const snap = x => structuredClone(x);
function bus() {
  const handlers = new Set();
  return {
    addListener: f => handlers.add(f),
    removeListener: f => handlers.delete(f),
    hasListener: f => handlers.has(f),
    fire: (...args) => [...handlers].forEach(f => f(...args)),
  };
}
function harness({
  dev = 'A',
  storage = synthetic('A'),
  locked = false,
  oldVault = false,
  featuresId = null,
  fixedId = null,
  denyBatch = false,
  connected = true,
  displayStatus = 200,
  denyFeatures = false,
  failKeysOnce = false,
  extraChains = false,
  cachedSolanaAccounts = [0],
} = {}) {
  let device = dev,
    overlay = false,
    now = Date.now(),
    restarts = 0,
    displayWait = null,
    batchWait = null,
    extraWait = null;
  const events = [],
    called = [],
    timers = new Set(),
    intervals = [],
    tabEvents = [];
  const changes = bus(),
    onMessage = bus(),
    no = async () => {};
  const area = (name, backing) => {
    const events = bus();
    const push = d => {
      events.fire(snap(d), name);
      changes.fire(snap(d), name);
    };
    return {
      onChanged: events,
      setAccessLevel: no,
      getKeys: async () => {
        if (failKeysOnce) {
          failKeysOnce = false;
          throw Error('private storage detail');
        }
        return Object.keys(backing);
      },
      async get(keys, cb) {
        const list =
          keys == null
            ? Object.keys(backing)
            : Array.isArray(keys)
              ? keys
              : typeof keys === 'string'
                ? [keys]
                : Object.keys(keys);
        const out = Object.fromEntries(list.filter(k => k in backing).map(k => [k, snap(backing[k])]));
        cb?.(out);
        return out;
      },
      async set(items, cb) {
        const d = {};
        for (const [k, v] of Object.entries(items)) {
          const old = backing[k];
          if (JSON.stringify(old) !== JSON.stringify(v)) d[k] = { oldValue: old, newValue: v };
          backing[k] = snap(v);
        }
        if (Object.keys(d).length) push(d);
        cb?.();
      },
      async remove(keys, cb) {
        const d = {};
        for (const k of [keys].flat()) {
          if (k in backing) d[k] = { oldValue: backing[k] };
          delete backing[k];
        }
        if (Object.keys(d).length) push(d);
        cb?.();
      },
      async clear(cb) {
        return this.remove(Object.keys(backing), cb);
      },
    };
  };
  const chrome = {
    storage: {
      local: area('local', storage),
      session: area('session', {}),
      sync: area('sync', {}),
      onChanged: changes,
    },
    runtime: {
      id: extId,
      getURL: p => extension + '/' + p,
      getManifest: () => manifest,
      getPlatformInfo: async () => ({ os: 'mac' }),
      onMessage,
      onInstalled: bus(),
      onConnect: bus(),
      onStartup: bus(),
      onMessageExternal: bus(),
      sendMessage: async m => {
        events.push(snap(m));
        return {};
      },
      reload() {
        restarts++;
      },
    },
    action: { onClicked: bus(), setBadgeText: no, setBadgeBackgroundColor: no, setIcon: no },
    sidePanel: { setPanelBehavior: no, open: no },
    windows: { get: async () => ({ id: 3, type: 'normal' }), getLastFocused: async () => ({ id: 3, type: 'normal' }) },
    tabs: {
      onRemoved: bus(),
      onUpdated: bus(),
      onActivated: bus(),
      query: async (q, cb) => {
        const tabs = [{ id: 1 }];
        cb?.(tabs);
        return tabs;
      },
      sendMessage: async (id, m) => {
        tabEvents.push(snap(m));
      },
    },
    alarms: { create: no, clear: no, onAlarm: bus() },
    commands: { onCommand: bus() },
    i18n: { getMessage: k => k },
  };
  const net = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input);
    const path = url.pathname,
      method = init.method || 'GET';
    let body = {};
    try {
      body = JSON.parse(init.body || '{}');
    } catch {}
    const access = new Headers(init.headers).get('X-KeepKey-Device-Access');
    called.push({ path, method, access, body, device });
    const json = (obj, status = 200) => Response.json(obj, { status });
    if (path === '/api/v1/user/register') return json({ success: true });
    if (path === '/api/v1/portfolio/balances') return json({ error: 'mock outage' }, 503);
    if (url.origin !== 'http://localhost:1646') return json({}, 404);
    if (path === '/api/health')
      return json({
        status: 'ok',
        device_connected: connected,
        device_locked: locked,
        deviceConnected: connected,
        deviceLocked: locked,
      });
    if (path === '/auth/pair' && method === 'GET') return json({ paired: true });
    if (path === '/api/v2/devices/active' && !oldVault)
      return json({ device_id: connected ? fixedId || device : null, state: locked ? 'needs_pin' : 'ready' });
    if (path === '/system/info/get-features' && denyFeatures) return json({ error: 'DEVICE_ACCESS_REQUIRED' }, 423);
    if (path === '/system/info/get-features')
      return connected
        ? json({
            label: 'Synthetic ' + device,
            device_id: featuresId || fixedId || device,
            model: 'KeepKey',
            major_version: 7,
            minor_version: 17,
            patch_version: 0,
            pin_protection: locked,
            pin_cached: !locked,
          })
        : json({ error: 'absent' }, 503);
    if (!connected) return json({ error: 'absent' }, 503);
    if (locked) return json({ code: 'DEVICE_ACCESS_REQUIRED' }, 423);
    if (path === '/api/pubkeys/batch' && denyBatch) return json({ code: 'DEVICE_ACCESS_REQUIRED' }, 423);
    if (path === '/api/pubkeys/batch') {
      const current = keyRow(device);
      if (batchWait) await batchWait;
      return json({ pubkeys: [current] });
    }
    if (extraChains && path.startsWith('/addresses/') && path !== '/addresses/eth') {
      let row = extraAddress(device)[path.split('/').at(-1)];
      if (path === '/addresses/solana') {
        // Desktop caches this route separately from the ETH batch. An
        // unlocked device can still return 423 on a cached-only read.
        const index = body.address_n?.[2] - H;
        if (index !== 0 && index !== 1) return json({ error: 'unexpected test account' }, 400);
        if (access === 'cached' && !cachedSolanaAccounts.includes(index))
          return json({ code: 'DEVICE_ACCESS_REQUIRED' }, 423);
        row = solAddress(device, index);
      }
      if (row) {
        if (extraWait && device === 'A') await extraWait;
        return json({ address: row });
      }
    }
    if (path === '/addresses/eth') {
      if (displayStatus !== 200 && body.show_display) return json({ message: 'raw-display-failure' }, displayStatus);
      const current = address(overlay && body.show_display ? 'B' : device);
      if (displayWait && body.show_display) await displayWait;
      return json({ address: current });
    }
    return json({}, 404);
  };
  function delay(cb, ms, ...args) {
    const t = setTimeout(() => {
      timers.delete(t);
      cb(...args);
    }, ms);
    timers.add(t);
    return t;
  }
  function interval(cb, ms, ...args) {
    const i = intervals.push({ cb: () => cb(...args), ms });
    return i;
  }
  class TestDate extends Date {
    static now() {
      return now;
    }
  }
  const log = () => {};
  const ctx = {
    chrome,
    fetch: net,
    self: null,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Headers,
    Response,
    Request,
    crypto: webcrypto,
    AbortSignal,
    AbortController,
    structuredClone,
    performance,
    Date: TestDate,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    ArrayBuffer,
    DataView,
    Blob,
    FormData,
    ReadableStream,
    TransformStream,
    WritableStream,
    queueMicrotask,
    location: { origin: extension, href: extension + '/background.iife.js' },
    navigator: { userAgent: 'Fixture Chrome', platform: 'MacIntel' },
    addEventListener() {},
    removeEventListener() {},
    console: { log, debug: log, error: log, info: log, warn: log, trace: log },
    setTimeout: delay,
    clearTimeout,
    setInterval: interval,
    clearInterval(i) {
      intervals[i - 1] = null;
    },
  };
  ctx.self = ctx;
  vm.runInNewContext(worker, ctx, { filename: 'background.iife.js', timeout: 3000 });
  const call = async (msg, sender = panel) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('timeout: ' + msg.type)), 2000);
      onMessage.fire(snap(msg), snap(sender), r => {
        clearTimeout(timer);
        resolve(snap(r));
      });
    });
  const status = async () => {
    const r = await call({ type: 'GET_APP' });
    return {
      a: r?.app?.pubkeys?.some(pk => pk.address === address('A')),
      b: r?.app?.pubkeys?.some(pk => pk.address === address('B')),
      ready: r?.app?.initialized,
    };
  };
  const boot = async () => {
    const output = await call({ type: 'ON_START' });
    await pause(35);
    if (debug)
      console.log(
        'boot',
        output?.state,
        await status(),
        'calls',
        called.map(x => x.path.split('/').slice(0, 3).join('/')).slice(0, 20),
        'intervals',
        intervals.filter(Boolean).map(i => i.ms),
      );
  };
  const tick = async (ms = 60000) => {
    now += ms;
    const jobs = intervals.filter(i => i?.ms === 5000);
    assert(jobs.length > 0, 'health poll present');
    await Promise.all(jobs.map(i => i.cb()));
    await pause(60);
  };
  const close = () => {
    timers.forEach(clearTimeout);
    assert(!called.some(x => /sign-transaction|broadcast|sign-message/.test(x.path)), 'no signing or broadcast calls');
    assert(!called.some(x => x.path === '/auth/pair' && x.method !== 'GET'), 'no pairing prompt');
  };
  return {
    call,
    status,
    boot,
    tick,
    close,
    events,
    storage,
    called,
    tabEvents,
    holdExtra: () => {
      let release;
      extraWait = new Promise(r => (release = r));
      return release;
    },
    holdBatch: () => {
      let release;
      batchWait = new Promise(r => (release = r));
      return release;
    },
    holdDisplay: () => {
      let release;
      displayWait = new Promise(r => (release = r));
      return release;
    },
    display: () => called.filter(c => c.path === '/addresses/eth' && c.body.show_display === true),
    restarts: () => restarts,
    change: dev => {
      device = dev;
    },
    mismatch: () => {
      overlay = true;
    },
    lock: state => {
      locked = state;
    },
    connect: state => {
      connected = state;
    },
  };
}

console.log('Worker', manifest.version, 'SHA-256', sha256);
let passed = 0,
  failed = 0;
async function check(title, test, options = {}) {
  const h = harness(options);
  try {
    await test(h);
    h.close();
    console.log('PASS', title);
    passed++;
  } catch (e) {
    console.log('FAIL', title, e.message?.slice(0, 180));
    if (debug)
      console.log(
        'events',
        h.events.map(x => x.type).slice(-12),
        'restarts',
        h.restarts(),
        'display',
        h.display().length,
      );
    h.close();
    failed++;
  }
}
const hasOld = h =>
  accountKeys.filter(k =>
    JSON.stringify(h.storage[k] ?? null)
      .toLowerCase()
      .includes(address('A')),
  );
const isClear = v => v == null || v === '' || (typeof v === 'object' && !Object.keys(v).length);
const denied = r => r?.success === false || !!r?.error;
await check('Boot on A with an existing watch cache', async h => {
  await h.boot();
  assert((await h.status()).a, 'A missing on cold start');
  assert.equal(h.display().length, 0);
});
// Two accounts in one watch-only wallet. Keep account zero first in the
// cache so a fallback to the first native balance or pubkey is detectable.
const secondAddress = '0x' + 'ef'.repeat(20);
const tokenCaip = networkId + '/erc20:0x' + '45'.repeat(20);
function twoAccounts() {
  const storage = synthetic('A');
  storage.keepkey_client_pubkeys.pubkeys.push({
    ...keyRow('A'),
    note: 'Ethereum account 1',
    networks: [networkId],
    address: secondAddress,
    accountIndex: 1,
    addressNList: [H + 44, H + 60, H + 1, 0, 0],
  });
  const cache = storage['keepkey-portfolio-cache'];
  cache.fingerprint = [address('A'), secondAddress].sort().join('|');
  const native = { ...cache.balances[0], isNative: true, priceUsd: '3000' };
  const token = { ...native, caip: tokenCaip, isNative: false, token: true, priceUsd: '1' };
  cache.balances = [
    native,
    { ...native, address: secondAddress, balance: '2' },
    { ...token, balance: '70' },
    { ...token, address: secondAddress, balance: '237' },
  ];
  return { connected: false, storage };
}
await check(
  'Account 1 resolves its own receive address and native balance',
  async h => {
    await h.boot();
    const result = await h.call({ type: 'SET_ASSET_CONTEXT', asset: { networkId, caip: networkId, accountIndex: 1 } });
    assert.equal(result?.address, secondAddress);
    assert.equal(result?.balance, '2');
    assert.equal((await h.call({ type: 'GET_PUBKEY_CONTEXT' }))?.pubkeyContext?.address, secondAddress);
    assert.equal(h.display().length, 0);
  },
  twoAccounts(),
);
await check(
  'Token selection preserves its account and never borrows the native balance or price',
  async h => {
    await h.boot();
    const asset = { networkId, caip: tokenCaip, token: true, address: secondAddress };
    const result = await h.call({ type: 'SET_ASSET_CONTEXT', asset });
    assert.equal(result?.balance, '237');
    assert.equal(result?.priceUsd, '1');
    assert.equal((await h.call({ type: 'GET_PUBKEY_CONTEXT' }))?.pubkeyContext?.address, secondAddress);
    const missing = await h.call({ type: 'SET_ASSET_CONTEXT', asset: { ...asset, caip: tokenCaip + '99' } });
    assert(!missing?.error);
    const stored = (await h.call({ type: 'GET_ASSET_CONTEXT' }))?.assets;
    assert.equal(stored?.caip, tokenCaip + '99');
    assert.equal(stored?.balance, undefined);
    assert.equal(stored?.priceUsd, undefined);
  },
  twoAccounts(),
);
await check(
  'Conflicting selectors leave the current account unchanged',
  async h => {
    await h.boot();
    const asset = { networkId, caip: networkId, address: secondAddress, accountIndex: 0 };
    assert(denied(await h.call({ type: 'SET_ASSET_CONTEXT', asset })));
    assert.equal((await h.call({ type: 'GET_ASSET_CONTEXT' }))?.assets?.address, address('A'));
    assert.equal(h.events.filter(m => m.type === 'ASSET_CONTEXT_UPDATED').length, 0);
  },
  twoAccounts(),
);
await check(
  'Missing RPC settings preserve the committed read-only account without claiming Send is ready',
  async h => {
    await h.boot();
    const chain = 'eip155:877777';
    const asset = { networkId: chain, caip: chain + '/slip44:60', accountIndex: 1 };
    const result = await h.call({ type: 'SET_ASSET_CONTEXT', asset });
    assert(result?.error);
    assert.equal(result?.assetContext?.networkId, chain);
    assert.equal((await h.call({ type: 'GET_PUBKEY_CONTEXT' }))?.pubkeyContext?.address, secondAddress);
    assert.equal(h.storage['web3-provider'].networkId, networkId);
  },
  twoAccounts(),
);
{
  const btc = 'bip122:000000000019d6689c085ae165831e93';
  const caip = btc + '/slip44:0';
  const storage = synthetic('A');
  const paths = [0, 1].map(index => ({
    note: 'Bitcoin account ' + index + ' Native Segwit (Bech32)',
    script_type: 'p2wpkh',
    networks: [btc],
    pubkey: 'fixture-key-' + index,
    type: 'xpub',
  }));
  storage.keepkey_client_pubkeys.pubkeys.push(...paths);
  const cache = storage['keepkey-portfolio-cache'];
  cache.fingerprint = [address('A'), ...paths.map(row => row.pubkey)].sort().join('|');
  cache.balances = paths.map(({ pubkey }, i) => ({
    pubkey,
    networkId: btc,
    isNative: true,
    caip,
    balance: String(i + 1),
  }));
  await check(
    'Two Bitcoin native Segwit paths use the selected account for Receive and Send amounts',
    async h => {
      await h.boot();
      const asset = { networkId: btc, caip, note: paths[1].note, script_type: 'p2wpkh', accountIndex: 1 };
      const result = await h.call({ type: 'SET_ASSET_CONTEXT', asset });
      assert.equal(result?.balance, '2');
      assert.equal((await h.call({ type: 'GET_PUBKEY_CONTEXT' }))?.pubkeyContext?.pubkey, paths[1].pubkey);
      assert(denied(await h.call({ type: 'SET_ASSET_CONTEXT', asset: { ...asset, accountIndex: 0 } })));
      const global = await h.call({ type: 'SET_ASSET_CONTEXT', asset: cache.balances[1] });
      assert.equal(global?.note, paths[1].note);
      assert.equal(global?.accountIndex, 1);
      assert.equal(h.display().length, 0);
    },
    { connected: false, storage },
  );
}
await check(
  'Stored A, initial boot B returns B only',
  async h => {
    await h.boot();
    const s = await h.status();
    assert(s.ready && s.b && !s.a, 'worker should only expose wallet B');
    const ctx = await h.call({ type: 'GET_ASSET_CONTEXT' });
    assert(!JSON.stringify(ctx).includes(address('A')), 'stored asset still contains A');
    assert.deepEqual(hasOld(h), [], 'storage still contains wallet A');
  },
  { dev: 'B' },
);
await check(
  'Boot A while matched, locked and view-only',
  async h => {
    await h.boot();
    assert.equal(h.display().length, 0);
    assert(!h.called.some(c => c.access === 'foreground'), 'no PIN or hardware display');
  },
  { locked: true },
);
await check(
  'Stored A, initial boot B locked cannot expose A',
  async h => {
    await h.boot();
    assert(!(await h.status()).a, 'old keys exposed on locked switch');
    const ctx = await h.call({ type: 'GET_ASSET_CONTEXT' });
    assert(!JSON.stringify(ctx).includes(address('A')), 'old context on locked switch');
    assert.deepEqual(hasOld(h), [], 'old persisted rows on locked switch');
  },
  { dev: 'B', locked: true },
);
await check('Connected A, then physical swap to B', async h => {
  await h.boot();
  h.change('B');
  await h.tick();
  const s = await h.status();
  assert(s.ready && s.b && !s.a, 'worker should expose B after hot swap');
  assert.deepEqual(hasOld(h), [], 'stale device A storage');
  const idx = h.events.findIndex(m => m.type === 'WALLET_IDENTITY_CHANGED');
  assert(idx >= 0, 'panel did not receive identity invalidation');
  assert(
    h.events.slice(idx + 1).some(m => m.type === 'KEEPKEY_STATE_CHANGED'),
    'no final panel state',
  );
  assert(
    h.tabEvents.some(m => m.type === 'ACCOUNTS_CHANGED' && m.accounts?.length === 0),
    'no site disconnect',
  );
  assert(!JSON.stringify(h.tabEvents).toLowerCase().includes(address('B')), 'new address leaked to sites');
});
for (const [name, msg] of [
  ['Show address', show('A')],
  ['Clear Storage', clear],
  ['Use active Vault wallet', reload],
]) {
  await check(name + ' denies ' + invalid.length + ' untrusted Chrome senders', async h => {
    await h.boot();
    const snapshot = snap(h.storage);
    for (const bad of invalid) {
      const r = await h.call(msg, bad);
      assert(denied(r), 'invalid sender received no rejection');
      assert(!r?.error?.startsWith('Unknown message type'), 'handler missing');
    }
    assert.equal(h.display().length, 0);
    assert.equal(h.restarts(), 0);
    assert.deepEqual(h.storage, snapshot);
  });
}
await check('Trusted panel shows canonical synthetic Ethereum address exactly once', async h => {
  await h.boot();
  const result = await h.call(show('A'));
  assert(result?.success, 'trusted panel display unsuccessful');
  assert.equal(h.display().length, 1);
  assert.equal(h.display()[0].access, 'foreground');
  assert.deepEqual(h.display()[0].body, { address_n: [H + 44, H + 60, H, 0, 0], show_display: true });
});
await check('Device display mismatch warns and remounts the panel', async h => {
  await h.boot();
  h.mismatch();
  const result = await h.call(show('A'));
  await pause(65);
  assert(result?.success === false && result?.mismatch === true, 'missing mismatch response');
  const idx = h.events.findIndex(m => m.type === 'WALLET_IDENTITY_CHANGED' && m.mismatch === true);
  assert(idx >= 0, 'missing mismatch warning');
  assert(
    h.events.slice(idx + 1).some(m => m.type === 'KEEPKEY_STATE_CHANGED'),
    'no final panel state',
  );
});
await check(
  'Trusted Clear Storage purges persisted identity and portfolio, reloads once, keeps preferences',
  async h => {
    await h.boot();
    Object.assign(h.storage, synthetic('A'));
    const result = await h.call(clear);
    assert(result?.success, 'trusted clear unsuccessful');
    await pause(250);
    const remaining = [
      ...accountKeys,
      'keepkey-api-key',
      'keepkey-completed',
      'keepkey-custom-evm-networks',
      'hiveConnectedOrigins',
      'hivePubkey:A',
    ].filter(k => !isClear(h.storage[k]));
    assert.deepEqual(remaining, [], 'uncleared key(s) ' + remaining.join(', '));
    assert.equal(h.storage['masking-settings']?.enableMetaMaskMasking, true);
    assert.equal(h.storage['keepkey-agent-control'], false);
    assert.equal(h.storage['keepkey-testnet-settings']?.showTestnets, true);
    assert.equal(h.restarts(), 1);
  },
);

await check(
  'Older Vault with no active-device endpoint detects B from features',
  async h => {
    await h.boot();
    const s = await h.status();
    assert(s.b && !s.a, 'no B on legacy probe');
    assert.deepEqual(hasOld(h), [], 'old context on older Vault');
  },
  { dev: 'B', oldVault: true },
);
await check(
  'Same device ID with a different primary key switches wallets',
  async h => {
    await h.boot();
    const s = await h.status();
    assert(s.b && !s.a, 'old primary address under same device ID');
    assert.deepEqual(hasOld(h), [], 'old context despite new primary');
  },
  { dev: 'B', fixedId: 'A' },
);
await check(
  'Vault reports active B and stale A features, old wallet stays hidden',
  async h => {
    await h.boot();
    const s = await h.status();
    assert(!s.a, 'conflicting device IDs exposed A');
    assert.deepEqual(hasOld(h), [], 'old context on identity disagreement');
  },
  { dev: 'B', featuresId: 'A' },
);
await check(
  'Cold Vault cache miss on unlocked device does not resurrect local A',
  async h => {
    await h.boot();
    assert(!(await h.status()).a, 'old primary address on cold miss');
    assert.deepEqual(hasOld(h), [], 'old context despite cold Vault');
    assert(!h.called.some(c => c.access === 'foreground'), 'prompted hardware on cold miss');
  },
  { denyBatch: true },
);
await check('Unexpected path sent by trusted panel denied without hardware', async h => {
  await h.boot();
  const r = await h.call({ ...show('A'), address_n: [H + 44, H + 60, H + 1, 0, 0] });
  assert(r?.success === false && r?.error, 'missing explicit denial');
  assert.equal(h.display().length, 0);
});
await check(
  'User declines hardware display, no raw Desktop error or identity change',
  async h => {
    await h.boot();
    const r = await h.call(show('A'));
    assert(r?.success === false && r?.error && !r.mismatch, 'expected decline');
    assert.equal(h.display().length, 1);
    assert(!r.error.includes('raw-display-failure'), 'raw Desktop error');
    assert(!h.events.some(m => m.type === 'WALLET_IDENTITY_CHANGED'), 'unexpected wallet reset');
  },
  { displayStatus: 403 },
);
await check('Change to locked B during active session drops A, does not auto-unlock', async h => {
  await h.boot();
  h.change('B');
  h.lock(true);
  await h.tick();
  assert(!(await h.status()).a, 'still exposing A after locked B');
  assert.deepEqual(hasOld(h), [], 'old context after locked B');
  assert(!h.called.some(c => c.access === 'foreground'), 'unexpected device prompt');
  assert(
    h.events.some(m => m.type === 'WALLET_IDENTITY_CHANGED'),
    'missing invalidation',
  );
});

await check('Concurrent show and clear requests during device display are rejected', async h => {
  await h.boot();
  const release = h.holdDisplay();
  const display = h.call(show('A'));
  await pause();
  const second = await h.call(show('A'));
  const reset = await h.call(clear);
  release();
  const first = await display;
  assert.equal(h.display().length, 1);
  assert.equal(h.restarts(), 0);
  assert(first?.success && second?.success === false && reset?.success === false, 'failed exclusivity');
});
await check('A leaves during device display, stale reply must not confirm A', async h => {
  await h.boot();
  const release = h.holdDisplay();
  const display = h.call(show('A'));
  await pause();
  h.change('B');
  release();
  const result = await display;
  await pause(70);
  assert(result?.success === false && result?.mismatch, 'accepted stale display answer');
  assert(
    h.events.some(x => x.type === 'WALLET_IDENTITY_CHANGED' && x.mismatch),
    'panel lacked warning',
  );
  assert.deepEqual(hasOld(h), [], 'old state after physical swap during display');
});
await check('Clear Storage during initial public key load fences off late A result', async h => {
  const release = h.holdBatch();
  const boot = h.call({ type: 'ON_START' });
  await pause();
  const wasPending = h.called.some(x => x.path === '/api/pubkeys/batch');
  const reset = await h.call(clear);
  release();
  await boot;
  await pause(65);
  assert(wasPending, 'test could not defer batch');
  assert(reset?.success, 'clear not accepted');
  assert.equal(h.restarts(), 1);
  assert.deepEqual(hasOld(h), [], 'late result restored wallet A');
});
await check(
  'Cold start with locked B and features 423 must respect active B',
  async h => {
    await h.boot();
    const state = await h.status();
    assert(!state.a, 'cached A exposed despite active B');
    assert.deepEqual(hasOld(h), [], 'A context after 423 on features');
  },
  { dev: 'B', locked: true, denyFeatures: true },
);
await check('Connected A → B drops old balance and receive data', async h => {
  await h.boot();
  h.change('B');
  await h.tick();
  for (const type of ['GET_APP_BALANCES', 'GET_ASSET_CONTEXT', 'GET_PUBKEY_CONTEXT', 'GET_PUBKEYS_FOR_NETWORK']) {
    const r = await h.call({ type, networkId });
    assert(!JSON.stringify(r).toLowerCase().includes(address('A')), 'exposes old wallet in ' + type);
  }
});
await check('Late panel request for A after switch to B rejected before display', async h => {
  await h.boot();
  h.change('B');
  await h.tick();
  const r = await h.call(show('A'));
  await pause(65);
  assert(r?.success === false && r?.mismatch === true, 'accepted stale panel request');
  assert.equal(h.display().length, 0);
});

await check(
  'One unavailable storage API fails safely, retried reset clears residual Hive data',
  async h => {
    await h.boot();
    const first = await h.call(clear);
    assert(
      first?.success === false && first?.error && !first.error.includes('private storage detail'),
      'raw storage failure leaked',
    );
    assert.equal(h.restarts(), 0);
    assert(!(await h.status()).a, 'wallet exposed after partial reset');
    const second = await h.call(clear);
    assert.equal(second?.success, true);
    assert.equal(h.restarts(), 1);
    assert.equal(h.storage['hivePubkey:A'], undefined);
  },
  { failKeysOnce: true },
);
await check('Simultaneous trusted Clear Storage requests produce one reload', async h => {
  await h.boot();
  const results = await Promise.all([h.call(clear), h.call(clear)]);
  assert.equal(results.filter(r => r?.success === true).length, 1);
  assert.equal(h.restarts(), 1);
});
await check(
  'Newly attached B replaces disconnected A watch cache after a single poll',
  async h => {
    await h.boot();
    assert((await h.status()).a, 'watch cache unavailable');
    h.connect(true);
    h.change('B');
    await h.tick(5000);
    const state = await h.status();
    assert(state.b && !state.a, 'active device ignored');
    assert.deepEqual(hasOld(h), [], 'previous wallet remained after B connected');
    assert(!h.called.some(c => c.access === 'foreground'), 'automatic hardware prompt');
  },
  { connected: false },
);
await check('Newly attached B replaces A within a five-second health poll on modern Vault', async h => {
  await h.boot();
  await h.tick(5000);
  h.change('B');
  await h.tick(5000);
  const state = await h.status();
  assert(state.b && !state.a, 'active device ignored');
  assert.deepEqual(hasOld(h), [], 'previous wallet remained after B connected');
  assert(!h.called.some(c => c.access === 'foreground'), 'automatic hardware prompt');
});
await check(
  'No broadcast of new address on cold switch',
  async h => {
    await h.boot();
    assert(
      h.tabEvents.some(m => m.type === 'ACCOUNTS_CHANGED' && m.accounts?.length === 0),
      'prior sessions not disconnected',
    );
    assert(!JSON.stringify(h.tabEvents).toLowerCase().includes(address('B')), 'address B sent to sites');
  },
  { dev: 'B' },
);

for (const action of ['poll', 'refresh', 'unlock']) {
  await check(
    'Switch wallets on unchanged hardware via ' + action,
    async h => {
      await h.boot();
      await h.tick(5000);
      if (action === 'unlock') {
        h.lock(true);
        await h.tick(5000);
        h.lock(false);
      }
      h.change('B');
      if (action === 'refresh') await h.call({ type: 'REFRESH_ALL_BALANCES' });
      else await h.tick(action === 'unlock' ? 5000 : 30000);
      const state = await h.status();
      assert(state.b && !state.a, 'still showing wallet A');
      assert.deepEqual(hasOld(h), []);
      assert(!h.called.some(c => c.access === 'foreground'), 'passive refresh prompted hardware');
      assert(h.tabEvents.some(e => e.type === 'ACCOUNTS_CHANGED' && e.accounts.length === 0));
    },
    { fixedId: 'A' },
  );
}
await check('Use active Vault wallet releases A and keeps pairing, preferences and history', async h => {
  await h.boot();
  h.change('B');
  const result = await h.call(reload);
  assert.equal(result.success, true);
  const state = await h.status();
  assert(state.b && !state.a);
  assert.deepEqual(hasOld(h), []);
  assert.equal(h.storage['keepkey-api-key'], auth);
  assert.equal(h.storage['keepkey-completed'][0].id, 'dummy');
  assert.equal(h.storage['masking-settings'].enableMetaMaskMasking, true);
  assert.equal(h.called.filter(c => c.path === '/api/pubkeys/batch' && c.access === 'foreground').length, 1);
  assert.equal(h.restarts(), 0);
});
await check('Use active Vault wallet rejects a device replacement mid-load', async h => {
  await h.boot();
  const finish = h.holdBatch();
  const reloadTask = h.call(reload);
  await pause();
  assert(h.called.some(c => c.access === 'foreground'));
  assert.equal((await h.call({ type: 'GET_KEEPKEY_STATE' })).state, 0);
  assert.equal((await h.call(reload)).success, false);
  h.change('B');
  finish();
  assert.equal((await reloadTask).success, false);
  assert(!(await h.status()).a);
  assert.deepEqual(hasOld(h), []);
});
for (const condition of ['offline', 'locked']) {
  await check('Use active Vault wallet discards A when ' + condition, async h => {
    await h.boot();
    h.change('B');
    if (condition === 'locked') h.lock(true);
    else h.connect(false);
    assert.equal((await h.call(reload)).success, false);
    assert(!(await h.status()).a);
    assert.deepEqual(hasOld(h), []);
    assert(!h.called.some(c => c.access === 'foreground'));
    assert.equal(h.storage['keepkey-api-key'], auth);
  });
}
for (const poll of [true, false]) {
  await check('An unplug during address display cannot confirm a late reply, poll=' + poll, async h => {
    await h.boot();
    const release = h.holdDisplay();
    const display = h.call(show('A'));
    await pause();
    h.connect(false);
    if (poll) await h.tick(5000);
    release();
    assert.equal((await display).success, false);
    if (poll) assert(h.events.some(e => e.type === 'KEEPKEY_STATE_CHANGED' && e.connection?.devicePresent === false));
  });
}
await check('Existing A balance is cached before switching, no stale A left after B', async h => {
  await h.boot();
  const old = await h.call({ type: 'GET_APP_BALANCES' });
  assert(JSON.stringify(old?.balances)?.includes(address('A')), 'expected A balance before switch');
  h.change('B');
  await h.tick();
  const next = await h.call({ type: 'GET_APP_BALANCES' });
  assert(!JSON.stringify(next?.balances)?.includes(address('A')), 'A balance exposed after switch');
});
await check('Two simultaneous ON_START events collapse to one Vault request', async h => {
  const [a, b] = await Promise.all([h.call({ type: 'ON_START' }), h.call({ type: 'ON_START' })]);
  assert.equal(a.state, 5);
  assert.equal(b.state, 5);
  assert.equal(h.called.filter(x => x.path === '/api/pubkeys/batch').length, 1);
});

{
  const orphanStorage = synthetic('A');
  delete orphanStorage.keepkey_client_pubkeys;
  delete orphanStorage.keepkey_client_device_info;
  delete orphanStorage.keepkey_client_last_paired;
  orphanStorage.keepkey_client_cache_enabled = false;
  await check(
    'Public key caching disabled with A orphaned asset on cold B boot',
    async h => {
      await h.boot();
      const state = await h.status();
      assert(state.b && !state.a, 'failed to load B');
      const active = await h.call({ type: 'GET_ASSET_CONTEXT' });
      assert(!JSON.stringify(active).includes(address('A')), 'orphan A context exposed');
      assert.deepEqual(hasOld(h), [], 'old data without public keys');
    },
    { storage: orphanStorage, dev: 'B' },
  );
  const dirty = synthetic('B');
  Object.assign(dirty, {
    'keepkey-portfolio-cache': synthetic('A')['keepkey-portfolio-cache'],
    'keepkey-asset-context': synthetic('A')['keepkey-asset-context'],
    'keepkey-evm-address': address('A'),
  });
  await check(
    'Upgrade after 0.0.42.3 already switched pubkeys to B but retained context A',
    async h => {
      await h.boot();
      const state = await h.status();
      assert(state.b && !state.a, 'failed to load B');
      const active = await h.call({ type: 'GET_ASSET_CONTEXT' });
      assert(!JSON.stringify(active).includes(address('A')), 'old A context exposed');
      assert.deepEqual(hasOld(h), [], 'old context from before upgrade remains');
    },
    { storage: dirty, dev: 'B' },
  );

  await check('Matching account context available on worker restart', async h => {
    await h.boot();
    const active = await h.call({ type: 'GET_ASSET_CONTEXT' });
    assert(active.assets?.address === address('A'), 'valid A context erased');
    assert.equal(h.storage['keepkey-evm-address'], address('A'));
    assert(!h.events.some(m => m.type === 'WALLET_IDENTITY_CHANGED'), 'false switch event');
  });
  const mismatchedContext = synthetic('B');
  mismatchedContext['keepkey-asset-context'] = synthetic('A')['keepkey-asset-context'];
  await check(
    'A context left alone after upgrade; B portfolio and pick already correct',
    async h => {
      await h.boot();
      const active = await h.call({ type: 'GET_ASSET_CONTEXT' });
      assert(!JSON.stringify(active).includes(address('A')), 'stale A context exposed');
    },
    { dev: 'B', storage: mismatchedContext },
  );
}

for (const [what, networkId, note, path] of [
  ['solana', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'Solana account 0', [H + 44, H + 501, H, H]],
  ['tron', 'tron:27Lqcw', 'Tron account 0', [H + 44, H + 195, H, 0, 0]],
  ['ton', 'ton:-239', 'TON account 0', [H + 44, H + 607, H]],
]) {
  await check(
    what + ' address displayed after swapping A to B, only canonical path',
    async h => {
      await h.boot();
      const prev = await h.call({ type: 'GET_PUBKEYS_FOR_NETWORK', networkId });
      assert.equal(prev.pubkeys?.[0]?.address, extraAddress('A')[what]);
      h.change('B');
      await h.tick();
      const current = await h.call({ type: 'GET_PUBKEYS_FOR_NETWORK', networkId });
      assert.equal(current.pubkeys?.[0]?.address, extraAddress('B')[what]);
      const r = await h.call({
        type: 'SHOW_ADDRESS_ON_DEVICE',
        networkId,
        note,
        accountIndex: 0,
        address: current.pubkeys[0].address,
      });
      assert.equal(r?.success, true);
      const requests = h.called.filter(c => c.path === '/addresses/' + what && c.body.show_display);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].access, 'foreground');
      assert.deepEqual(requests[0].body, { address_n: path, show_display: true });
    },
    { extraChains: true },
  );
}
await check(
  'Late cached Solana, Tron, TON reads from A cannot overwrite B',
  async h => {
    const release = h.holdExtra();
    await h.boot();
    h.change('B');
    await h.tick();
    release();
    await pause(40);
    for (const data of [h.storage.keepkey_client_pubkeys, (await h.call({ type: 'GET_APP' })).app]) {
      const keys = data.pubkeys.map(row => row.address);
      for (const addr of Object.values(extraAddress('A'))) assert(!keys.includes(addr), 'old A rows returned');
      for (const addr of Object.values(extraAddress('B'))) assert(keys.includes(addr), 'missing B rows');
    }
  },
  { extraChains: true },
);

{
  const solana = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
  const sol = { networkId: solana, caip: solana + '/slip44:501', symbol: 'SOL' };
  const cold = { extraChains: true, cachedSolanaAccounts: [] };
  const receive = (asset = sol) => ({ type: 'SET_ASSET_CONTEXT', forReceive: true, asset });
  const reads = h => h.called.filter(c => c.path === '/addresses/solana');
  const foreground = h => reads(h).filter(c => c.access === 'foreground');
  const checkDerivation = (h, index = 0) => {
    const calls = foreground(h);
    assert.equal(calls.length, 1, 'expected a single user-initiated Solana address read');
    assert.deepEqual(calls[0].body.address_n, [H + 44, H + 501, H + index, H]);
    assert.equal(calls[0].body.show_display ?? false, false, 'Receive must not initiate Show on KeepKey');
  };
  // Receive checks both GETs against the committed selection. A late
  // prefetch alone can populate the wallet while leaving the asset empty.
  const checkReceive = async (h, asset, index = 0, dev = 'A') => {
    const result = await h.call(receive(asset));
    assert(!result?.error, result?.error);
    const stored = (await h.call({ type: 'GET_ASSET_CONTEXT' }))?.assets;
    const chosen = (await h.call({ type: 'GET_PUBKEY_CONTEXT' }))?.pubkeyContext;
    const expected = solAddress(dev, index);
    for (const ctx of [result, stored]) {
      assert.equal(ctx?.networkId, asset.networkId);
      assert.equal(ctx.caip, asset.caip);
      assert.equal(ctx.address, expected, 'missing or incorrect SOL address');
      assert.equal(ctx.accountIndex, index);
      assert(
        ctx.pubkeys?.some(pk => pk.address === expected && pk.accountIndex === index),
        'missing SOL asset row',
      );
    }
    assert.equal(chosen?.address, expected, 'incorrect SOL Receive row');
    assert.equal(chosen.accountIndex, index);
    assert.equal(chosen.note, 'Solana account ' + index);
  };
  await check(
    'Cold SOL cache leaves ETH usable and derives only on an explicit Receive action',
    async h => {
      await h.boot();
      assert.equal((await h.call({ type: 'GET_PUBKEY_CONTEXT' })).pubkeyContext.address, address('A'));
      const detail = await h.call({ type: 'SET_ASSET_CONTEXT', asset: sol });
      assert.equal(detail?.networkId, solana);
      assert.equal((await h.call({ type: 'GET_PUBKEY_CONTEXT' })).pubkeyContext, null);
      assert(
        reads(h).some(c => c.access === 'cached'),
        'missing passive SOL probe',
      );
      assert.equal(foreground(h).length, 0);
      await checkReceive(h, detail);
      await checkReceive(h, sol);
      checkDerivation(h);
    },
    cold,
  );
  await check(
    'SPL, Solana devnet and SOL use one account while retaining their own asset IDs',
    async h => {
      await h.boot();
      const devnet = 'solana:EtWTRABZaYq6iMfeYKA7Kzv3HTKFbW7R';
      await checkReceive(h, { networkId: solana, caip: solana + '/spl:' + 'E'.repeat(44), token: true });
      await checkReceive(h, { networkId: devnet, caip: devnet + '/slip44:501' });
      await checkReceive(h, sol);
      checkDerivation(h);
    },
    cold,
  );
  await check(
    'Late SOL prefetch repairs the empty selection on Receive without asking the device again',
    async h => {
      const release = h.holdExtra();
      await h.boot();
      const detail = await h.call({ type: 'SET_ASSET_CONTEXT', asset: sol });
      assert.equal(detail.pubkeys.length, 0);
      release();
      await pause(40);
      await checkReceive(h, detail);
      assert.equal(foreground(h).length, 0);
    },
    { extraChains: true },
  );
  for (const index of [0, 1]) {
    const storage = synthetic('A');
    storage['keepkey-accounts-by-network'] = { [solana]: [0, 1] };
    await check(
      'SOL Receive resolves account ' + index + ' when only the other account is warm',
      async h => {
        await h.boot();
        const rows = (await h.call({ type: 'GET_PUBKEYS_FOR_NETWORK', networkId: solana })).pubkeys;
        assert.deepEqual(
          rows.map(row => row.accountIndex),
          [1 - index],
        );
        const target = index === 0 ? sol : { ...sol, accountIndex: index, note: 'Solana account 1' };
        await checkReceive(h, target, index);
        checkDerivation(h, index);
      },
      { extraChains: true, cachedSolanaAccounts: [1 - index], storage },
    );
  }
  for (const condition of ['locked', 'unplugged']) {
    await check(
      'Cold SOL Receive waits for a deliberate retry after the device was ' + condition,
      async h => {
        await h.boot();
        const blocked = await h.call(receive());
        assert(!blocked?.address && !blocked?.assetContext?.address);
        h.lock(false);
        h.connect(true);
        await h.tick();
        assert.equal(foreground(h).length, 0);
        await checkReceive(h, sol);
        checkDerivation(h);
      },
      { ...cold, locked: condition === 'locked', connected: condition !== 'unplugged' },
    );
  }
  const quotes = h => h.called.filter(c => c.path === '/api/v2/swap/quote');
  const quote = toCaip => ({
    type: 'SWAP_REQUEST',
    action: 'quote',
    params: { fromCaip: 'eip155:1/slip44:60', toCaip, amount: '0.01', fromAddress: address('A') },
  });
  await check(
    'Swap quote after a locked start reads the missing SOL address once unlocked',
    async h => {
      await h.boot();
      h.lock(true);
      await h.tick();
      const denied = await h.call(quote(sol.caip));
      assert(denied?.ok === false && /no receive address/i.test(denied.error), 'locked quote proceeded');
      assert.equal(foreground(h).length, 0, 'locked device was asked for an address');
      h.lock(false);
      await h.tick();
      await h.call(quote(sol.caip));
      await h.call(quote(sol.caip));
      checkDerivation(h);
      assert.deepEqual(
        quotes(h).map(c => c.body.toAddress),
        [extraAddress('A').solana, extraAddress('A').solana],
      );
    },
    cold,
  );
  await check(
    'Untrusted senders cannot use a swap quote to read a SOL address',
    async h => {
      await h.boot();
      for (const sender of invalid) await h.call(quote(sol.caip), sender);
      assert.equal(foreground(h).length, 0);
    },
    cold,
  );
  await check(
    'Untrusted senders cannot initiate a foreground SOL Receive request',
    async h => {
      await h.boot();
      for (const sender of invalid) {
        assert(denied(await h.call(receive(), sender)), 'untrusted SOL Receive request accepted');
      }
      assert.equal(foreground(h).length, 0);
      assert.equal((await h.call({ type: 'GET_ASSET_CONTEXT' })).assets.address, address('A'));
    },
    cold,
  );
  for (const change of ['device', 'passphrase', 'cleared selection']) {
    await check(
      'Discard a late SOL Receive response after ' +
        (change === 'cleared selection' ? 'clearing the selection' : 'a ' + change + ' switch'),
      async h => {
        await h.boot();
        const release = h.holdExtra();
        const pending = h.call(receive());
        await pause();
        checkDerivation(h);
        if (change === 'cleared selection') await h.call({ type: 'CLEAR_ASSET_CONTEXT' });
        else h.change('B');
        // A passphrase change must be detected even before the next poll.
        if (change === 'device') await h.tick();
        release();
        const stale = await pending;
        for (const snapshot of [stale, h.events, h.storage, await h.call({ type: 'GET_APP' })]) {
          assert(!JSON.stringify(snapshot).includes(solAddress('A', 0)), 'late SOL A address escaped');
        }
        if (change === 'cleared selection') assert.equal((await h.call({ type: 'GET_ASSET_CONTEXT' })).assets, null);
        else {
          if (change === 'passphrase') await h.tick();
          await checkReceive(h, sol, 0, 'B');
        }
      },
      { ...cold, fixedId: change === 'passphrase' ? 'A' : null },
    );
  }
  for (const dev of ['A', 'B']) {
    const saved = synthetic('B');
    delete saved['keepkey-evm-address'];
    const key = { networks: [solana], note: 'Solana account 0', address: extraAddress(dev).solana, accountIndex: 0 };
    saved['keepkey-asset-context'] = {
      networkId: solana,
      caip: solana + '/slip44:501',
      address: key.address,
      pubkeys: [key],
      note: key.note,
      accountIndex: 0,
    };
    await check(
      dev === 'A'
        ? 'Stored SOL A vs connected B with no EVM selection'
        : 'Missing SOL rows at startup allow safe re-selection after prefetch',
      async h => {
        await h.boot();
        const active = await h.call({ type: 'GET_ASSET_CONTEXT' });
        if (dev === 'A') assert(!JSON.stringify(active).includes(key.address), 'old A SOL context remains accessible');
        else {
          // A cold dynamic account is intentionally dropped when registration is still pending.
          if (!active?.assets) {
            assert(
              h.events.some(m => m.type === 'ASSET_CONTEXT_CLEARED'),
              'no cold context drop event',
            );
            const rows = await h.call({ type: 'GET_PUBKEYS_FOR_NETWORK', networkId: solana });
            assert.equal(rows?.pubkeys?.[0]?.address, key.address, 'expected dynamic account B');
            const result = await h.call({
              type: 'SET_ASSET_CONTEXT',
              asset: {
                networkId: solana,
                caip: solana + '/slip44:501',
                address: key.address,
                accountIndex: 0,
                note: key.note,
              },
            });
            assert(!result?.error, 'manual reselection failed');
          }
          assert.equal(
            (await h.call({ type: 'GET_ASSET_CONTEXT' }))?.assets?.address,
            key.address,
            'matching SOL should remain selectable',
          );
          assert.equal(
            (await h.call({ type: 'GET_PUBKEY_CONTEXT' }))?.pubkeyContext?.address,
            key.address,
            'receive must show selected SOL B',
          );
        }
      },
      { dev: 'B', extraChains: true, storage: saved },
    );
  }
}
console.log('Total', { passed, failed });
if (failed) process.exitCode = 1;
