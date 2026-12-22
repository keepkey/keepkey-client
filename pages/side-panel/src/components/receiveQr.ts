import QRCode from 'qrcode';

// Return an effect cleanup so late QR or logo results cannot repaint a new selection.
export function loadReceiveQr(
  address: string,
  logo: string | undefined,
  setSrc: (data: string) => void,
  onError: () => void,
) {
  let current = true;
  const generate = async () => {
    const data = await QRCode.toDataURL(address, {
      width: 200,
      margin: 2,
      errorCorrectionLevel: logo ? 'H' : 'M',
    });
    if (!current) return;
    // Keep the plain QR if the coin logo fails to load.
    setSrc(data);
    if (!logo) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const qr = new window.Image();
    const icon = new window.Image();
    qr.src = data;
    icon.crossOrigin = 'anonymous';
    icon.src = logo;
    await Promise.all([qr.decode(), icon.decode()]);
    if (!current) return;
    canvas.width = qr.width;
    canvas.height = qr.height;
    ctx.drawImage(qr, 0, 0);
    const size = qr.width * 0.25;
    ctx.beginPath();
    ctx.arc(qr.width / 2, qr.height / 2, size / 2 + 4, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(qr.width / 2, qr.height / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(icon, (qr.width - size) / 2, (qr.height - size) / 2, size, size);
    setSrc(canvas.toDataURL());
  };
  void generate().catch(() => {
    if (current) onError();
  });
  return () => {
    current = false;
  };
}
