import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectDevicePose } from '../../pages/content/src/devicePose';
import { followActivePage, followDevice } from '../../pages/side-panel/src/components/deviceMotion';
import { DEVICE_POSE_PORT, devicePose, isDevicePose, pagePose } from './devicePose';

// Fake Chrome events keep the panel and tab lifecycle testable without
// requesting a wallet, navigating, or starting Chrome.
function channel<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>();
  return {
    addListener: (fn: (...args: Args) => void) => listeners.add(fn),
    removeListener: (fn: (...args: Args) => void) => listeners.delete(fn),
    emit: (...args: Args) => listeners.forEach(fn => fn(...args)),
    listeners,
  };
}

const origin = 'chrome-extension://test-id';
function makePort() {
  return {
    sender: { id: 'test-id', origin, url: origin + '/side-panel/index.html' },
    name: DEVICE_POSE_PORT,
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onDisconnect: channel<[]>(),
    onMessage: channel<[unknown]>(),
  };
}

function browser(side: 'left' | 'right' = 'right') {
  const ports: ReturnType<typeof makePort>[] = [];
  const tabs = {
    connect: vi.fn(() => {
      const port = makePort();
      ports.push(port);
      return port;
    }),
    getCurrent: vi.fn(async (): Promise<{ id: number } | undefined> => undefined),
    query: vi.fn(async () => [{ id: 9 }]),
    onActivated: channel<[{ tabId: number; windowId: number }]>(),
    onUpdated: channel<[number, { status: string }]>(),
  };
  const windows = { getCurrent: async () => ({ id: 7, focused: true }), onFocusChanged: channel<[number]>() };
  vi.stubGlobal('chrome', {
    tabs,
    windows,
    runtime: { id: 'test-id' },
    sidePanel: { getLayout: async () => ({ side }) },
  });
  return { ports, tabs, windows };
}

function mouse() {
  const listeners = new Map<string, (e: object) => void>();
  const doc = {
    hidden: false,
    addEventListener: (key: string, fn: (e: object) => void) => listeners.set(key, fn),
    removeEventListener: (key: string) => listeners.delete(key),
  };
  const win = {
    ...doc,
    innerWidth: 1000,
    innerHeight: 800,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
    cancelAnimationFrame: clearTimeout,
    setTimeout,
    clearTimeout,
    top: {} as object,
  };
  win.top = win;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const move = (props = {}) =>
    listeners.get('pointermove')?.({
      pointerType: 'mouse',
      isTrusted: true,
      clientX: 200,
      clientY: 400,
      buttons: 0,
      ...props,
    });
  return { win, doc, move, listeners };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('KeepKey cursor motion', () => {
  it('points towards the cursor with continuous motion at either panel edge', () => {
    const right = { side: 'right' as const, center: 0.25 };
    const left = { side: 'left' as const, center: 0.25 };
    expect(pagePose(right, 1, 0.25)).toEqual(devicePose(-1, 0));
    expect(pagePose(left, 0, 0.25)).toEqual(devicePose(1, 0));
    expect(pagePose(right, 0, 0.25).yaw).toBeLessThan(pagePose(right, 1, 0.25).yaw);
    expect(pagePose(left, 1, 0.25).yaw).toBeGreaterThan(pagePose(left, 0, 0.25).yaw);
    expect(devicePose(0, -0.2).pitch).toBeGreaterThan(devicePose(0, 0.2).pitch);
    for (const x of [-20, -3, -1, 0, 1, 3, 20]) {
      for (const y of [-1, -0.5, 0, 0.5, 1]) expect(isDevicePose(devicePose(x, y))).toBe(true);
    }
    for (const input of [{ yaw: 1.5, pitch: 0 }, { yaw: 90, pitch: 120 }, { yaw: '35deg', pitch: 0 }, {}])
      expect(isDevicePose(input)).toBe(false);
  });

  it('rejects a non-panel sender, a tab masquerading as a panel, and a frame', () => {
    browser();
    const { win, listeners } = mouse();
    const port = makePort();
    const open = (p: unknown) => connectDevicePose(p as chrome.runtime.Port);
    open({ ...port, sender: { ...port.sender, origin: 'https://example.invalid' } });
    open({ ...port, sender: { ...port.sender, tab: { id: 1 } } });
    win.top = {};
    open(port);
    expect(port.disconnect).toHaveBeenCalledTimes(3);
    expect(listeners.size).toBe(0);
  });

  it('only sends changed angles for trusted mouse motion, once per frame, until disconnected', () => {
    vi.useFakeTimers();
    browser();
    const { move, doc, listeners } = mouse();
    const port = makePort();
    connectDevicePose(port as unknown as chrome.runtime.Port);
    port.onMessage.emit({ side: 'right', center: NaN });
    expect(listeners.size).toBe(0);
    port.onMessage.emit({ side: 'right', center: 0.25 });
    move({ isTrusted: false });
    move({ buttons: 1 });
    move({ pointerType: 'touch' });
    doc.hidden = true;
    move();
    doc.hidden = false;
    vi.advanceTimersByTime(20);
    expect(port.postMessage).not.toHaveBeenCalled();
    move({ clientX: 0 });
    move({ clientX: 999 });
    move();
    vi.advanceTimersByTime(20);
    move();
    vi.advanceTimersByTime(20);
    expect(port.postMessage.mock.calls).toEqual([[devicePose(-2.6, 0.25)]]);
    listeners.get('pointerout')?.({ pointerType: 'mouse', relatedTarget: null });
    expect(port.postMessage).toHaveBeenLastCalledWith(null);
    move();
    port.onDisconnect.emit();
    vi.advanceTimersByTime(20);
    expect(port.postMessage).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it('targets only the active top frame in the host window and ignores retired ports', async () => {
    const { ports, tabs, windows } = browser('left');
    const apply = vi.fn();
    const page = followActivePage(() => 0.4, apply);
    await vi.waitFor(() => expect(ports).toHaveLength(1));
    expect(tabs.query).toHaveBeenCalledWith({ windowId: 7, active: true });
    expect(tabs.connect).toHaveBeenCalledWith(9, { frameId: 0, name: DEVICE_POSE_PORT });
    expect(ports[0].postMessage).toHaveBeenCalledWith({ side: 'left', center: 0.4 });
    tabs.onActivated.emit({ windowId: 77, tabId: 30 });
    expect(ports).toHaveLength(1);
    tabs.onActivated.emit({ windowId: 7, tabId: 31 });
    expect(ports[0].disconnect).toHaveBeenCalledOnce();
    apply.mockClear();
    ports[0].onMessage.emit(devicePose(1, 1));
    ports[1].onMessage.emit({ yaw: 999, pitch: 0 });
    expect(apply).not.toHaveBeenCalled();
    ports[1].onMessage.emit(devicePose(2, 0.5));
    expect(apply).toHaveBeenCalledWith(devicePose(2, 0.5));
    tabs.onUpdated.emit(31, { status: 'loading' });
    expect(ports[1].disconnect).toHaveBeenCalledOnce();
    tabs.onUpdated.emit(31, { status: 'complete' });
    expect(ports).toHaveLength(3);
    windows.onFocusChanged.emit(-1);
    expect(ports[2].disconnect).toHaveBeenCalledOnce();
    page.stop();
    expect(
      tabs.onActivated.listeners.size + tabs.onUpdated.listeners.size + windows.onFocusChanged.listeners.size,
    ).toBe(0);
  });

  it('never opens a port when the panel has closed or runs in a standalone tab', async () => {
    const { tabs } = browser();
    followActivePage(() => 0.5, vi.fn()).stop();
    tabs.getCurrent.mockResolvedValue({ id: 2 });
    const page = followActivePage(() => 0.5, vi.fn());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tabs.query).not.toHaveBeenCalled();
    page.stop();
  });

  it('pauses offscreen and for reduced motion, then disposes listeners on unmount', async () => {
    const { ports } = browser();
    const { win, listeners } = mouse();
    const prefs = {
      matches: false,
      addEventListener: win.addEventListener,
      removeEventListener: win.removeEventListener,
    };
    Object.assign(win, { matchMedia: () => prefs });
    let intersect!: (entries: { isIntersecting: boolean }[]) => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(fn: typeof intersect) {
          intersect = fn;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const style = { setProperty: vi.fn(), removeProperty: vi.fn() };
    const stop = followDevice({
      style,
      getBoundingClientRect: () => ({ top: 100, height: 120 }),
    } as unknown as HTMLElement);
    intersect([{ isIntersecting: true }]);
    expect(listeners.has('pointermove')).toBe(false);
    prefs.matches = true;
    listeners.get('change')?.({});
    await vi.waitFor(() => expect(ports).toHaveLength(1));
    ports[0].onMessage.emit({ yaw: -15, pitch: 4 });
    expect(style.setProperty).toHaveBeenCalledWith('--kk-yaw', '-15deg');
    intersect([{ isIntersecting: false }]);
    expect(ports[0].disconnect).toHaveBeenCalledOnce();
    expect(listeners.has('pointermove')).toBe(false);
    expect(style.removeProperty).toHaveBeenCalledWith('--kk-yaw');
    stop();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
  });
});
