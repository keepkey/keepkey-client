// The page and panel share a pose at their common edge. Across the panel,
// horizontal distance is in half-panel widths (±1). The adjacent tab adds
// two more units. Ease towards a limit so the glass stays readable.
export const DEVICE_POSE_PORT = 'keepkey-device-pose';
export type PanelSide = 'left' | 'right';
export type DevicePose = { yaw: number; pitch: number };
export type Placement = { side: PanelSide; center: number };

export function devicePose(x: number, y: number): DevicePose {
  return { yaw: Math.round(34 * Math.tanh(x * 0.6)), pitch: Math.round(-11 - 24 * Math.tanh(y * 3.2)) };
}

export function pagePose({ side, center }: Placement, x: number, y: number) {
  return devicePose(side === 'left' ? 1 + 2 * x : -1 - 2 * (1 - x), y - center);
}

export function isDevicePose(value: unknown): value is DevicePose {
  if (!value || typeof value !== 'object') return false;
  const { yaw, pitch } = value as DevicePose;
  return Number.isInteger(yaw) && Math.abs(yaw) <= 34 && Number.isInteger(pitch) && pitch >= -35 && pitch <= 13;
}

// One update at most per paint. Never inspect the page, event target, clicks
// or keys. Both surfaces discard the event as soon as the angle is computed.
export function followMouse(move: (x: number, y: number) => void, leave: () => void) {
  let frame = 0;
  const stopFrame = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
  };
  const onMove = (event: PointerEvent) => {
    if (!event.isTrusted || event.pointerType !== 'mouse' || event.buttons || document.hidden) return;
    const { clientX, clientY } = event;
    stopFrame();
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (window.innerWidth && window.innerHeight && !document.hidden)
        move(clientX / window.innerWidth, clientY / window.innerHeight);
    });
  };
  const onLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || event.relatedTarget) return;
    stopFrame();
    leave();
  };
  window.addEventListener('pointermove', onMove, { capture: true, passive: true });
  window.addEventListener('pointerout', onLeave, { capture: true, passive: true });
  return () => {
    stopFrame();
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerout', onLeave, true);
  };
}
