import {
  DEVICE_POSE_PORT,
  devicePose,
  followMouse,
  isDevicePose,
  type DevicePose,
  type PanelSide,
} from '../../../../chrome-extension/src/devicePose';

// Connect directly to the top frame of just the active tab in this panel's
// window. Navigation replaces the content script, so retire its port too.
export function followActivePage(center: () => number, apply: (pose: DevicePose | null) => void) {
  let current: chrome.runtime.Port | undefined;
  let windowId: number | undefined;
  let tabId: number | undefined;
  let side: PanelSide = 'right';
  let disposed = false;
  let generation = 0;
  let focused = false;

  const calibrate = () => {
    if (!current) return;
    try {
      current.postMessage({ side, center: center() });
    } catch {
      // A frame can navigate between measuring and sending.
    }
  };
  const disconnect = () => {
    ++generation;
    const old = current;
    current = undefined;
    old?.disconnect();
    apply(null);
  };
  const connect = (id: number) => {
    disconnect();
    tabId = id;
    if (!focused || disposed) return;
    const port = chrome.tabs.connect(id, { frameId: 0, name: DEVICE_POSE_PORT });
    current = port;
    port.onDisconnect.addListener(() => {
      // Chrome pages and tabs opened before an extension update may have
      // no content script. Leave animation within the panel working.
      void chrome.runtime.lastError;
      if (current !== port) return;
      current = undefined;
      apply(null);
    });
    port.onMessage.addListener((pose: unknown) => {
      if (current === port && (pose === null || isDevicePose(pose))) apply(pose);
    });
    calibrate();
  };
  const refresh = async () => {
    const token = ++generation;
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    if (token === generation && tab?.id != null) connect(tab.id);
  };
  const activated = (info: chrome.tabs.TabActiveInfo) => {
    if (info.windowId === windowId) connect(info.tabId);
  };
  const updated = (id: number, change: chrome.tabs.TabChangeInfo) => {
    if (id !== tabId || !focused) return;
    if (change.status === 'loading') disconnect();
    if (change.status === 'complete' && !current) connect(id);
  };
  const focus = (id: number) => {
    focused = id === windowId;
    if (focused) void refresh().catch(disconnect);
    else disconnect();
  };
  const start = async () => {
    // SidePanel.getLayout is available in Chrome 140+. Older Chrome docks
    // on the right by default. Only the real side panel connects to tabs.
    const panel = chrome.sidePanel as { getLayout?: () => Promise<{ side: PanelSide }> } | undefined;
    const [win, tab, layout] = await Promise.all([
      chrome.windows.getCurrent(),
      chrome.tabs.getCurrent(),
      panel?.getLayout?.().catch(() => undefined),
    ]);
    if (disposed || tab || win.id == null) return;
    windowId = win.id;
    focused = win.focused;
    side = layout?.side ?? 'right';
    chrome.tabs.onActivated.addListener(activated);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.windows.onFocusChanged.addListener(focus);
    if (focused) await refresh();
  };
  void start().catch(disconnect);
  return {
    calibrate,
    stop() {
      disposed = true;
      disconnect();
      if (windowId == null) return;
      chrome.tabs.onActivated.removeListener(activated);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.windows.onFocusChanged.removeListener(focus);
    },
  };
}

// An address never uses this controller. The device moves via CSS only,
// without a React render on pointer moves or an animation loop at rest.
export function followDevice(stage: HTMLElement) {
  const motion = window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)');
  let visible = false;
  let stop: (() => void) | undefined;
  const start = () => {
    let source: 'panel' | 'page' | undefined;
    let settle = 0;
    const reset = () => {
      source = undefined;
      for (const key of ['--kk-yaw', '--kk-pitch', '--kk-roll', '--kk-light']) stage.style.removeProperty(key);
    };
    const pose = (from: 'panel' | 'page', angles: DevicePose | null) => {
      if (!angles && from !== source) return;
      window.clearTimeout(settle);
      if (!angles) {
        // Cross the gap between page and panel without snapping to rest.
        settle = window.setTimeout(reset, 140);
        return;
      }
      source = from;
      stage.style.setProperty('--kk-yaw', angles.yaw + 'deg');
      stage.style.setProperty('--kk-pitch', angles.pitch + 'deg');
      stage.style.setProperty('--kk-roll', angles.yaw * 0.11 + 'deg');
      stage.style.setProperty('--kk-light', angles.yaw * 1.35 + '%');
    };
    const center = () => {
      const rect = stage.getBoundingClientRect();
      return Math.min(1, Math.max(0, (rect.top + rect.height / 2) / window.innerHeight));
    };
    const stopPanel = followMouse(
      (x, y) => pose('panel', devicePose(2 * x - 1, y - center())),
      () => pose('panel', null),
    );
    const page = followActivePage(center, angles => pose('page', angles));
    window.addEventListener('scroll', page.calibrate, true);
    window.addEventListener('resize', page.calibrate);
    return () => {
      stopPanel();
      page.stop();
      window.removeEventListener('scroll', page.calibrate, true);
      window.removeEventListener('resize', page.calibrate);
      window.clearTimeout(settle);
      reset();
    };
  };
  const sync = () => {
    if (visible && motion.matches && !document.hidden) stop ??= start();
    else {
      stop?.();
      stop = undefined;
    }
  };
  const observer = new IntersectionObserver(entries => {
    visible = entries.some(entry => entry.isIntersecting);
    sync();
  });
  observer.observe(stage);
  motion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  return () => {
    observer.disconnect();
    motion.removeEventListener('change', sync);
    document.removeEventListener('visibilitychange', sync);
    stop?.();
  };
}
