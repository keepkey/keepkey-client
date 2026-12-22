// Minimal ambient typing for `qrcode` (no @types/qrcode installed). Covers
// the QR on Receive and its monochrome device preview.
declare module 'qrcode' {
  interface QRCodeToDataURLOptions {
    margin?: number;
    width?: number;
    color?: { dark?: string; light?: string };
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
  }

  function toDataURL(text: string, options?: QRCodeToDataURLOptions): Promise<string>;
  function toDataURL(
    text: string,
    options: QRCodeToDataURLOptions,
    callback: (error: Error | null | undefined, url: string) => void,
  ): void;
  function toDataURL(text: string, callback: (error: Error | null | undefined, url: string) => void): void;

  function create(text: string): { modules: { size: number; get(row: number, column: number): number } };
  const _default: { toDataURL: typeof toDataURL; create: typeof create };
  export default _default;
}
