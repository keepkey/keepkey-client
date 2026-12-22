import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildPortfolio, HIDDEN_CHAINS_KEY, type BalanceRow, type ChainAsset, type FirmwareVersion } from './portfolio';

function hiddenSet(raw: unknown) {
  return new Set<string>(Array.isArray(raw) ? raw.filter(id => typeof id === 'string') : []);
}

// One wallet snapshot feeds the dashboard, total, asset detail and Receive.
// An old worker reply must never replace a newer refresh or wallet.
export function usePortfolio(paired: boolean) {
  const [assets, setAssets] = useState<ChainAsset[]>([]);
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [firmware, setFirmware] = useState<FirmwareVersion | null>(null);
  const [hidden, setHidden] = useState(new Set<string>());
  const [loading, setLoading] = useState(true);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const reads = useRef({ balances: 0, catalog: 0 });

  const loadCatalog = useCallback(async () => {
    const id = ++reads.current.catalog;
    try {
      const [catalog, fw, settings] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'GET_ASSETS' }),
        chrome.runtime.sendMessage({ type: 'GET_FIRMWARE_VERSION' }).catch(() => null),
        chrome.storage.local.get(HIDDEN_CHAINS_KEY),
      ]);
      if (id !== reads.current.catalog) return;
      if (!Array.isArray(catalog?.assets) || !catalog.assets.length) throw new Error('Missing chain list');
      setAssets(catalog.assets);
      setFirmware(fw?.version ?? null);
      setHidden(hiddenSet(settings[HIDDEN_CHAINS_KEY]));
      setCatalogError(false);
    } catch {
      if (id === reads.current.catalog) setCatalogError(true);
    }
  }, []);

  const loadBalances = useCallback(async (force = false) => {
    const id = ++reads.current.balances;
    try {
      const result = await chrome.runtime.sendMessage({ type: force ? 'REFRESH_ALL_BALANCES' : 'GET_APP_BALANCES' });
      if (id !== reads.current.balances) return;
      if (!Array.isArray(result?.balances)) throw new Error('Missing wallet snapshot');
      setBalances(result.balances);
      setBalanceError(result.error || null);
    } catch {
      if (id === reads.current.balances) setBalanceError('Balance request failed');
    } finally {
      if (id === reads.current.balances) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!paired) return;
    const generation = reads.current;
    setLoading(true);
    void loadCatalog();
    void loadBalances();

    const listener = (message: { type: string; state?: number }, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id || sender.tab) return;
      // Cold starts can deliver SOL and other accounts after mount.
      if (message.type === 'BALANCES_UPDATED') {
        void loadBalances();
        // A cold worker may learn the firmware and Desktop-only networks
        // after the first catalog read.
        void loadCatalog();
      }
      if (message.type === 'KEEPKEY_STATE_CHANGED' && message.state === 5) void loadCatalog();
    };
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[HIDDEN_CHAINS_KEY]) void loadCatalog();
    };
    chrome.runtime.onMessage.addListener(listener);
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      generation.balances++;
      generation.catalog++;
      chrome.runtime.onMessage.removeListener(listener);
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, [paired, loadBalances, loadCatalog]);

  const saveHidden = async (ids: Set<string>) => {
    await chrome.storage.local.set({ [HIDDEN_CHAINS_KEY]: Array.from(ids) });
    setHidden(ids);
  };
  const refresh = () => Promise.all([loadCatalog(), loadBalances(true)]);
  const portfolio = useMemo(
    () => buildPortfolio(assets, balances, firmware, hidden),
    [assets, balances, firmware, hidden],
  );
  return { portfolio, balances, loading, balanceError, catalogError, hidden, saveHidden, loadCatalog, refresh };
}
