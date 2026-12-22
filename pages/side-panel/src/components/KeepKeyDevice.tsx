import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { networkIdToIcon } from '@extension/shared';
import { networkLogo } from '../styles/networkLogos';
import { getChainDisplayName } from './chainDisplay';
import { KeepKeyWordmark } from './KeepKeyWordmark';
import { followDevice } from './deviceMotion';

// Balance the lines instead of leaving a few characters alone at the end.
// Long addresses get the whole OLED. The text stays one exact, selectable
// string — no inserted whitespace, case folding or hidden middle characters.
export function deviceLayout(length: number) {
  const qr = length <= 54;
  const columns = qr ? 18 : length <= 104 ? 26 : 34;
  const lines = Math.max(1, Math.ceil(length / columns));
  return { qr, columns: Math.ceil(length / lines), lines };
}

// Firmware shows a small QR beside the address. Render the real matrix from
// the same local string, without sending the address to a rendering service.
function DeviceQr({ address }: { address: string }) {
  const qr = useMemo(() => {
    try {
      const { modules } = QRCode.create(address);
      const size = modules.size;
      let path = '';
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (modules.get(y, x)) path += `M${x} ${y}h1v1h-1z`;
        }
      }
      return { size: size + 8, path };
    } catch {
      return null;
    }
  }, [address]);
  if (!qr) return null;
  return (
    <svg className="kk-oled-qr" viewBox={`-4 -4 ${qr.size} ${qr.size}`} aria-hidden="true" shapeRendering="crispEdges">
      <path d={qr.path} fill="#050609" />
    </svg>
  );
}

interface DeviceProps {
  address?: string;
  mismatch?: boolean;
  hero?: boolean;
  followCursor?: boolean;
  networkId?: string;
}

// Resolve from the network, never a token contract or its artwork. The
// regular KeepKey coin endpoint also supplies the dashboard's native icons.
function DeviceLogo({ networkId }: { networkId?: string }) {
  const [failed, setFailed] = useState(false);
  if (!networkId) return <KeepKeyWordmark />;
  const name = getChainDisplayName(networkId);
  const local = networkLogo(networkId);
  if (failed || !/^[a-z0-9-]+:[a-zA-Z0-9_-]+$/.test(networkId)) {
    return <span className="kk-device-name">{name}</span>;
  }
  return (
    <img
      className="kk-device-logo"
      src={local ?? networkIdToIcon(networkId)}
      alt={name}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function KeepKeyDevice({ address, mismatch, hero, networkId, followCursor = true }: DeviceProps) {
  const scene = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!hero || address || !followCursor || !scene.current) return;
    return followDevice(scene.current);
  }, [hero, address, followCursor]);
  const { qr, columns, lines } = deviceLayout(address?.length ?? 0);
  return (
    <span
      className={address ? 'kk-device' : hero ? 'kk-device kk-device-hero' : 'kk-device kk-device-mini'}
      aria-hidden={address || hero ? undefined : true}
      role={hero ? 'img' : undefined}
      aria-label={
        hero ? (networkId ? `KeepKey preview · ${getChainDisplayName(networkId)}` : 'KeepKey preview') : undefined
      }>
      <span className="kk-device-scene" ref={scene}>
        <span className="kk-device-body">
          <span className="kk-device-back" />
          <span className="kk-device-end kk-device-left" />
          <span className="kk-device-end kk-device-right" />
          <span className="kk-device-bottom" />
          <span className="kk-device-top">
            <span className="kk-device-switch" />
          </span>
          <span className="kk-device-glass">
            {address ? (
              <span className="kk-oled">
                {qr && !mismatch && <DeviceQr address={address} />}
                <span className="kk-oled-content">
                  {lines <= 3 && <span className="kk-oled-title">Receive address</span>}
                  <span
                    dir="ltr"
                    className="kk-oled-address"
                    style={{ width: `${columns + 0.2}ch`, fontSize: qr ? '4.9cqw' : lines <= 4 ? '4.6cqw' : '3.8cqw' }}>
                    {address}
                  </span>
                </span>
              </span>
            ) : hero || networkId ? (
              <DeviceLogo key={networkId ?? 'keepkey'} networkId={networkId} />
            ) : (
              <svg className="kk-device-mark" viewBox="0 0 18 22" fill="none" aria-hidden="true">
                <path d="M3 1v20M16 6 5 14m4-3 8 10" stroke="currentColor" strokeWidth="3" />
              </svg>
            )}
          </span>
        </span>
      </span>
    </span>
  );
}
