export interface PanelConnection {
  keepkeyState: number | null;
  deviceLocked: boolean;
  devicePresent: boolean;
}

const isState = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6;

/** Null clears transient UI, including an open Receive QR and device checks. */
export function watchPanelWallet(update: (connection: PanelConnection | null, mismatch?: boolean) => void) {
  let wasPresent = false;
  let acceptSnapshot = true;
  const applyState = (message: any) => {
    // State 5 can mean the paired Desktop is serving cached accounts.
    // Close the previous QR immediately, then allow the watch-only view.
    const devicePresent = message.connection?.devicePresent === true;
    if (wasPresent && !devicePresent) update(null);
    wasPresent = devicePresent;
    update({ keepkeyState: message.state, deviceLocked: !!message.connection?.deviceLocked, devicePresent });
  };
  const listener = (message: any, sender: chrome.runtime.MessageSender) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (message?.type === 'WALLET_IDENTITY_CHANGED') {
      acceptSnapshot = false;
      wasPresent = false;
      update(null, message.mismatch === true);
    } else if (message?.type === 'KEEPKEY_STATE_CHANGED' && isState(message.state)) {
      acceptSnapshot = false;
      applyState(message);
    }
  };
  chrome.runtime.onMessage.addListener(listener);
  // A warm worker only broadcasts changes. Subscribe before the passive read
  // so a switch during startup always wins over an older wallet snapshot.
  const readState = async () => {
    let response;
    try {
      response = await chrome.runtime.sendMessage({ type: 'GET_KEEPKEY_STATE' });
    } catch {
      return; // The worker can restart. Wait for its next status event.
    }
    if (acceptSnapshot && isState(response?.state)) applyState(response);
  };
  void readState();
  return () => {
    acceptSnapshot = false;
    chrome.runtime.onMessage.removeListener(listener);
  };
}

/** The worker clears its live session and persisted data together, then reloads. */
export async function clearWalletStorage(): Promise<boolean> {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'CLEAR_WALLET_STORAGE' });
    return response?.success === true;
  } catch {
    return false;
  }
}
