import { isSidePanelSender } from '../../../chrome-extension/src/background/senderSite';
import {
  DEVICE_POSE_PORT,
  followMouse,
  pagePose,
  type DevicePose,
  type Placement,
} from '../../../chrome-extension/src/devicePose';

// Only the visible side panel can request this isolated, one-tab animation.
// No DOM bridge, wallet messages, worker, logs, storage or network requests.
export function connectDevicePose(port: chrome.runtime.Port) {
  if (port.name !== DEVICE_POSE_PORT) return;
  if (!port.sender || port.sender.tab || !isSidePanelSender(port.sender, chrome.runtime.id) || window.top !== window) {
    port.disconnect();
    return;
  }
  let placement: Placement | undefined;
  let last: DevicePose | null = null;
  let stop: (() => void) | undefined;
  const send = (pose: DevicePose | null) => {
    if (pose?.pitch === last?.pitch && pose?.yaw === last?.yaw) return;
    last = pose;
    try {
      port.postMessage(pose);
    } catch {
      stop?.();
    }
  };
  port.onMessage.addListener((next: Placement) => {
    if (next?.side !== 'left' && next?.side !== 'right') return;
    if (!Number.isFinite(next.center) || next.center < 0 || next.center > 1) return;
    placement = next;
    stop ??= followMouse(
      (x, y) => {
        if (placement) send(pagePose(placement, x, y));
      },
      () => send(null),
    );
  });
  port.onDisconnect.addListener(() => stop?.());
}
