import React, { useState, useEffect } from 'react';
import { Box, Button, Flex, Switch, Text } from '@chakra-ui/react';
import { AddIcon, ChevronRightIcon } from '@chakra-ui/icons';
import { AssetIcon } from './AssetIcon';
import { getChainDisplayName } from './chainDisplay';
import type { Portfolio } from './portfolio';

interface Chain {
  name: string;
  image?: string;
  networkId: string;
  isEnabled: boolean;
  required: string | null;
}

/** `eip155:1` is readable and worth showing in full; a bip122 genesis hash is
 *  not, so it gets middle-truncated. */
const shortChainId = (networkId: string): string => {
  const [ns, ref = ''] = networkId.split(':');
  if (!ref) return networkId;
  const short = ref.length > 12 ? `${ref.slice(0, 6)}…${ref.slice(-4)}` : ref;
  return `${ns}:${short}`;
};

/** Collapsible group (the "collapse the category" ask). The header carries the
 *  enabled/total count so a collapsed section still says what is on inside it —
 *  otherwise collapsing hides the only thing the screen is about. */
const ChainSection = ({
  title,
  chains,
  isOpen,
  onToggle,
  children,
}: {
  title: string;
  chains: Chain[];
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) => {
  const enabled = chains.filter(c => c.isEnabled).length;
  return (
    <Box mt={4}>
      <Flex
        as="button"
        onClick={onToggle}
        width="100%"
        alignItems="center"
        gap={2}
        height="40px"
        px={1}
        borderBottom="1px solid"
        borderColor="kk.line"
        background="transparent"
        cursor="pointer"
        aria-expanded={isOpen}
        _hover={{ '& .kk-section-title': { color: 'kk.text' } }}>
        <ChevronRightIcon
          boxSize={4}
          color="kk.faint"
          transform={isOpen ? 'rotate(90deg)' : 'none'}
          transition="transform 200ms cubic-bezier(.2,.8,.2,1)"
        />
        <Text className="kk-eyebrow kk-section-title" flex="1" textAlign="left">
          {title}
        </Text>
        <Text className="mono" fontSize="11px" color={enabled > 0 ? 'kk.accent' : 'kk.faint'}>
          {enabled}/{chains.length}
        </Text>
      </Flex>
      {isOpen && <Box animation="kk-rise 300ms cubic-bezier(.2,.8,.2,1) both">{children}</Box>}
    </Box>
  );
};

interface AssetSelectProps {
  setShowAssetSelect: (show: boolean) => void;
  chains: Portfolio['chains'];
  hidden: ReadonlySet<string>;
  saveHidden: (ids: Set<string>) => Promise<void>;
  loadCatalog: () => Promise<void>;
  catalogError: boolean;
}

export function AssetSelect({
  setShowAssetSelect,
  chains,
  hidden,
  saveHidden,
  loadCatalog,
  catalogError,
}: AssetSelectProps) {
  // Stage choices until Save. Refreshing the catalog preserves pending edits,
  // including preferences for networks currently unavailable on this device.
  const [draft, setDraft] = useState(() => new Map<string, boolean>());
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const blockchains: Chain[] = chains.map(({ asset, required }) => {
    const name = getChainDisplayName(asset.networkId);
    return {
      networkId: asset.networkId,
      image: asset.icon,
      name: name === asset.networkId ? asset.name : name,
      required,
      isEnabled: !required && (draft.get(asset.networkId) ?? !hidden.has(asset.networkId)),
    };
  });

  const setAll = (enabled: boolean) =>
    setDraft(new Map(blockchains.filter(c => !c.required).map(c => [c.networkId, enabled])));

  const handleContinue = async () => {
    const ids = new Set(hidden);
    for (const chain of blockchains) {
      if (chain.required) continue;
      if (chain.isEnabled) ids.delete(chain.networkId);
      else ids.add(chain.networkId);
    }
    setSaving(true);
    setSaveFailed(false);
    try {
      await saveHidden(ids);
      setShowAssetSelect(false);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const renderChain = (chain: Chain) => {
    const lock = chain.required;
    return (
      <Flex
        key={chain.networkId}
        alignItems="center"
        gap={3}
        height="60px"
        px={1}
        borderBottom="1px solid"
        borderColor="kk.line"
        opacity={lock ? 0.55 : 1}
        title={chain.networkId}>
        <AssetIcon src={chain.image} symbol={chain.name} size={28} />
        <Box flex="1" minWidth={0}>
          <Text fontSize="14px" fontWeight={500} color="kk.text" noOfLines={1}>
            {chain.name}
          </Text>
          <Text fontSize="11px" color="kk.faint" className="mono" mt="3px" noOfLines={1}>
            {lock ? `REQUIRES FIRMWARE ${lock}+` : shortChainId(chain.networkId)}
          </Text>
        </Box>
        <Switch
          isChecked={chain.isEnabled && !lock}
          isDisabled={!!lock || saving}
          onChange={() => setDraft(prev => new Map(prev).set(chain.networkId, !chain.isEnabled))}
          aria-label={`Enable ${chain.name}`}
        />
      </Flex>
    );
  };

  // Group and sort chains by type
  const { UTXO, EVM, others } = blockchains.reduce(
    (acc, chain) => {
      if (chain.networkId.startsWith('bip122:')) acc.UTXO.push(chain);
      else if (chain.networkId.startsWith('eip155:')) acc.EVM.push(chain);
      else acc.others.push(chain);
      return acc;
    },
    { UTXO: [] as Chain[], EVM: [] as Chain[], others: [] as Chain[] },
  );

  const handleAddEvmChain = () => window.open('https://chainlist.org/', '_blank', 'noopener,noreferrer');

  // Sections start collapsed unless they already hold an enabled chain, so the
  // screen opens on what the user actually has rather than on 20 rows of
  // everything. Initialised once, after the first load resolves.
  const [openSections, setOpenSections] = useState<Record<string, boolean> | null>(null);
  useEffect(() => {
    if (openSections || blockchains.length === 0) return;
    const anyOn = (list: Chain[]) => list.some(c => c.isEnabled);
    setOpenSections({ UTXO: anyOn(UTXO), EVM: anyOn(EVM), Other: anyOn(others) });
  }, [blockchains, openSections, UTXO, EVM, others]);

  const sections = openSections ?? { UTXO: false, EVM: false, Other: false };
  const toggleSection = (key: string) => setOpenSections({ ...sections, [key]: !sections[key] });

  return (
    <Flex direction="column" flex="1" minHeight={0}>
      <Box flex="1" minHeight={0} overflowY="auto">
        {/* Bulk utilities are flat text actions, not buttons. They are not the
            point of the screen and three outlined buttons read as three
            competing primaries (§0: chips and text buttons stay flat). */}
        <Flex alignItems="center" gap={4} height="40px" px={1}>
          <Button
            variant="link"
            size="xs"
            className="mono"
            color="kk.dim"
            onClick={() => setAll(true)}
            isDisabled={saving}>
            SELECT ALL
          </Button>
          <Button
            variant="link"
            size="xs"
            className="mono"
            color="kk.dim"
            onClick={() => setAll(false)}
            isDisabled={saving}>
            CLEAR
          </Button>
          <Box flex="1" />
          <Button variant="link" size="xs" className="mono" color="kk.dim" onClick={loadCatalog} isDisabled={saving}>
            REFRESH
          </Button>
        </Flex>

        <Text color="kk.dim" fontSize="xs" px={1}>
          Choose which chains appear on Home and in Receive. Hidden balances still count toward your total.
        </Text>
        {catalogError && (
          <Text role="alert" color="kk.warn" fontSize="sm">
            Couldn’t load the chain list. Try Refresh.
          </Text>
        )}
        {UTXO.length > 0 && (
          <ChainSection title="UTXO chains" chains={UTXO} isOpen={sections.UTXO} onToggle={() => toggleSection('UTXO')}>
            {UTXO.map(renderChain)}
          </ChainSection>
        )}

        {EVM.length > 0 && (
          <ChainSection title="EVM chains" chains={EVM} isOpen={sections.EVM} onToggle={() => toggleSection('EVM')}>
            {EVM.map(renderChain)}
            {/* Was a gold keycap stranded mid-scroll. A screen gets one gold
                primary and it lives in the footer (§4, §9), so this becomes a
                flat mono action matching "ADD A CHAIN" on the dashboard. */}
            <Box
              as="button"
              onClick={handleAddEvmChain}
              height="48px"
              border={0}
              background="transparent"
              color="kk.faint"
              fontSize="11px"
              className="mono"
              letterSpacing="0.1em"
              cursor="pointer"
              display="flex"
              alignItems="center"
              gap="8px"
              px={1}
              _hover={{ color: 'kk.accent' }}>
              <AddIcon boxSize="10px" />
              <span>ADD AN EVM CHAIN</span>
            </Box>
          </ChainSection>
        )}

        {others.length > 0 && (
          <ChainSection
            title="Other chains"
            chains={others}
            isOpen={sections.Other}
            onToggle={() => toggleSection('Other')}>
            {others.map(renderChain)}
          </ChainSection>
        )}
      </Box>

      {/* The screen's single gold primary, in a fixed footer (§4). */}
      <Box flex="none" pt={3} pb="22px" borderTop="1px solid" borderColor="kk.line">
        {saveFailed && (
          <Text role="alert" color="kk.warn" mb={2}>
            Couldn’t save chains. Try again.
          </Text>
        )}
        <Button width="100%" height="48px" isLoading={saving} isDisabled={catalogError} onClick={handleContinue}>
          Save chains
        </Button>
      </Box>
    </Flex>
  );
}

export default AssetSelect;
