import { vi } from 'vitest';

// The Node 18 test environment supplies EventTarget and Event but lacks
// the CustomEvent used by EIP-6963 during provider registration.
export function stubBrowserEvents() {
  if (typeof CustomEvent !== 'undefined') return;
  class BrowserCustomEvent<T> extends Event {
    readonly detail: T | null;

    constructor(type: string, options?: CustomEventInit<T>) {
      super(type, options);
      this.detail = options?.detail ?? null;
    }
  }
  vi.stubGlobal('CustomEvent', BrowserCustomEvent);
}
