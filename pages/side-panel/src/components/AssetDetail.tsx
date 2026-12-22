import React, { useState, useEffect } from 'react';
import {
  VStack,
  Box,
  Flex,
  Text,
  Button,
  useToast,
  IconButton,
  Spinner,
  Tabs,
  TabList,
  TabPanels,
  Tab,
  TabPanel,
  Badge,
} from '@chakra-ui/react';
import { ArrowUpIcon, ArrowDownIcon, CopyIcon, CheckIcon, ExternalLinkIcon, RepeatIcon } from '@chakra-ui/icons';
import { AssetIcon } from './AssetIcon';
import { assetHolding } from './portfolio';
import { deriveReceiveAddress, detailAddress } from './addressDisplay';
import { KeepKeyDevice } from './KeepKeyDevice';
import { KNOWN_EVM_CHAINS, EVM_NATIVE_GAS } from './header/headerConstants';
import { getExplorerAddressUrl, getExplorerTxUrl } from '@extension/shared';
import { Tokens } from './Tokens';
import { requestStorage } from '@extension/storage';
import { formatDistanceToNow } from 'date-fns';
import { HiveConnectedSites } from './HiveConnectedSites';

interface AssetDetailProps {
  asset: any;
  balances: any[];
  onSend: () => void;
  onReceive: () => void;
  onSwap?: () => void;
  deviceView?: boolean;
  followCursor?: boolean;
}

// Hive account breakdown → label/value rows for the detail page. Zero lines are
// dropped so a simple account isn't cluttered; HP and RC always show.
const fmtHive = (v: string, unit: string): string =>
  `${parseFloat(v || '0').toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit}`;
function hiveHoldingRows(hh: any): Array<[string, string]> {
  const rows: Array<[string, string]> = [['Hive Power', fmtHive(hh.hp, 'HP')]];
  if (parseFloat(hh.hbd || '0') > 0) rows.push(['HBD', fmtHive(hh.hbd, 'HBD')]);
  if (parseFloat(hh.hiveSavings || '0') > 0) rows.push(['Savings (HIVE)', fmtHive(hh.hiveSavings, 'HIVE')]);
  if (parseFloat(hh.hbdSavings || '0') > 0) rows.push(['Savings (HBD)', fmtHive(hh.hbdSavings, 'HBD')]);
  const pend: string[] = [];
  if (parseFloat(hh.pendingHive || '0') > 0) pend.push(fmtHive(hh.pendingHive, 'HIVE'));
  if (parseFloat(hh.pendingHbd || '0') > 0) pend.push(fmtHive(hh.pendingHbd, 'HBD'));
  if (parseFloat(hh.pendingHp || '0') > 0) pend.push(fmtHive(hh.pendingHp, 'HP'));
  if (pend.length) rows.push(['Pending rewards', pend.join(' · ')]);
  if (parseFloat(hh.hpDelegatedOut || '0') > 0) rows.push(['Delegated out', fmtHive(hh.hpDelegatedOut, 'HP')]);
  if (parseFloat(hh.hpDelegatedIn || '0') > 0) rows.push(['Delegated in', fmtHive(hh.hpDelegatedIn, 'HP')]);
  rows.push(['Resource Credits', `${Math.round(hh.rcPercent || 0)}%`]);
  if (hh.poweringDown) rows.push(['Powering down', `${fmtHive(hh.powerDownWeeklyHp, 'HP')} / week`]);
  return rows;
}

const AssetDetail = ({ asset, balances, onSend, onReceive, onSwap, deviceView, followCursor }: AssetDetailProps) => {
  // Key the result to its originating context. A network change must hide
  // the old address in that render, before any effects or worker replies.
  const [resolved, setResolved] = useState<{ selection: typeof asset; address: string } | null>(null);
  const address = resolved && resolved.selection === asset ? resolved.address : '';
  const loadingAddress = resolved?.selection !== asset;
  const [hasCopied, setHasCopied] = useState(false);
  const [events, setEvents] = useState<any[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const toast = useToast();

  const isEvm = asset.networkId?.startsWith('eip155:');
  const isUtxo = asset.networkId?.startsWith('bip122:');
  // Hive supports Send (native HIVE transfer via the vault) and Receive, but
  // has no swap route yet — gate only Swap off.
  const noSwap = asset.networkId === 'hive:beeab0de';

  const { quantity: totalBalance, value: totalUsdValue, price: priceUsd } = assetHolding(asset, balances);

  // Build icon URL
  const iconUrl = asset.icon || `https://api.keepkey.info/coins/${btoa(asset.caip || '').replace(/=+$/, '')}.png`;

  // EVM native-asset labeling. The dashboard rows carry the chain's short symbol
  // as the "asset" (Base→BASE, Arbitrum→ARB, Optimism→OP), but those chains pay
  // gas in ETH — so the page should read "Ethereum / ETH on Base". Only relabel
  // the *native* row (never an ERC-20): a token like USDC keeps its own name.
  const chainMeta = isEvm ? KNOWN_EVM_CHAINS[asset.networkId as keyof typeof KNOWN_EVM_CHAINS] : undefined;
  // Only the native row gets gas-asset relabeling. The symbol-match fallback
  // (for native rows that arrive without isNative set) must exclude ERC-20s —
  // otherwise the ARB/OP/MATIC *governance tokens*, whose tickers equal their
  // chain's dropdown symbol, get mislabeled as "Ethereum / ETH on Arbitrum".
  // Token rows reliably carry token:true through SET_ASSET_CONTEXT.
  const isNativeRow = asset.isNative === true || (!asset.token && !!chainMeta && asset.symbol === chainMeta.symbol);
  const gasAsset = isEvm && isNativeRow ? EVM_NATIVE_GAS[asset.networkId as keyof typeof EVM_NATIVE_GAS] : undefined;
  const displaySymbol = gasAsset?.symbol ?? asset.symbol;
  const displayName = gasAsset?.name ?? asset.name ?? asset.symbol;
  const networkName = chainMeta?.name ?? asset.name;
  // "on <network>" only when the gas asset differs from its host chain (ETH on
  // Base) — not for a chain's own namesake token (ETH on Ethereum, AVAX on
  // Avalanche).
  const showNetworkBadge = !!gasAsset && !!networkName && gasAsset.name !== networkName;

  useEffect(() => {
    let current = true;
    setHasCopied(false);
    const resolveAddress = async (): Promise<string> => {
      if (!asset.networkId) return '';
      // An xpub is not a receive address. Derive the exact UTXO path by note.
      if (isUtxo) return deriveReceiveAddress(asset.networkId, asset);
      const rows =
        asset.pubkeys ??
        (
          await chrome.runtime.sendMessage({
            type: 'GET_PUBKEYS_FOR_NETWORK',
            networkId: asset.networkId,
          })
        )?.pubkeys;
      return Array.isArray(rows) ? detailAddress(asset, rows) : '';
    };
    void resolveAddress()
      .catch(() => '')
      .then(address => {
        if (!current) return;
        setResolved({ selection: asset, address });
        if (isEvm && address) {
          // The worker updates the cache and broadcasts BALANCES_UPDATED.
          void chrome.runtime
            .sendMessage({ type: 'GET_EVM_BALANCE', networkId: asset.networkId, address })
            .catch(() => {});
        }
      });
    return () => {
      current = false;
    };
  }, [asset, isEvm, isUtxo]);

  // Load activity events filtered by networkId
  useEffect(() => {
    const loadEvents = async () => {
      setEventsLoading(true);
      try {
        const data = await requestStorage.getEvents();
        if (data && data.length > 0) {
          const filtered = data
            .filter((e: any) => e.networkId === asset.networkId)
            .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
          setEvents(filtered);
        } else {
          setEvents([]);
        }
      } catch {
        setEvents([]);
      }
      setEventsLoading(false);
    };
    loadEvents();
  }, [asset.networkId]);

  const handleCopy = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setHasCopied(true);
      toast({ title: 'Address copied!', status: 'success', duration: 2000 });
      setTimeout(() => setHasCopied(false), 2000);
    } catch {
      toast({ title: 'Copy failed', status: 'error', isClosable: true });
    }
  };

  const handleOpenExplorer = () => {
    if (!address) return;
    const url = getExplorerAddressUrl(asset.networkId, address);
    if (url) {
      window.open(url, '_blank');
    } else {
      toast({ title: 'No explorer available for this network', status: 'info', duration: 2000 });
    }
  };

  const formatAddr = (addr: string) => {
    if (!addr) return '';
    if (addr.length <= 20) return addr;
    return `${addr.slice(0, 10)}...${addr.slice(-8)}`;
  };

  const formatUsd = (value: number) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);

  const isUtxoNetwork = asset.networkId?.startsWith('bip122:');

  return (
    <Flex direction="column" h="100%" minH={0}>
      {deviceView && (
        <Box flexShrink={0} sx={{ '& .kk-device-hero': { width: 'min(64%, 216px, 28vh)' } }}>
          <KeepKeyDevice hero networkId={asset.networkId} followCursor={followCursor} />
        </Box>
      )}
      <Box px={2} pt={3} pb={1} flexShrink={0}>
        <Flex align="center" gap={3} mb={4}>
          <AssetIcon src={iconUrl} symbol={displaySymbol} size={32} />
          <Box flex={1} minW={0}>
            <Flex align="center" gap={2} minW={0}>
              <Text fontSize="15px" fontWeight={500} color="kk.text" isTruncated>
                {displayName}
              </Text>
              <Text className="kk-eyebrow" flexShrink={0}>
                {displaySymbol}
              </Text>
            </Flex>
            {showNetworkBadge && (
              <Text fontSize="11px" color="kk.faint" className="mono" mt="2px" isTruncated>
                on {networkName}
              </Text>
            )}
          </Box>
          {asset.networkId === 'tron:27Lqcw' && <TronLinkBadge />}
        </Flex>

        <Text className="kk-eyebrow">Holding</Text>
        <Text className="kk-numeral" fontSize="34px" lineHeight="1.1" mt="6px" color="kk.text">
          {totalBalance === null ? '—' : <DustAmount value={totalBalance} />} {displaySymbol}
        </Text>
        <Flex gap={3} mt="6px" className="mono" fontSize="13px">
          <Text color="kk.dim">{totalUsdValue === null ? '—' : formatUsd(totalUsdValue)}</Text>
          {priceUsd > 0 && <Text color="kk.faint">@ {formatUsd(priceUsd)}</Text>}
        </Flex>
      </Box>

      {/* Actions — three equal keycaps, one gold (§9). Send/Receive/Swap were
          a gold keycap beside two flat text links, which read as one button
          and two afterthoughts. */}
      <Box
        px={2}
        pb={3}
        flexShrink={0}
        display="grid"
        gridTemplateColumns={onSwap && !noSwap ? 'repeat(3,1fr)' : 'repeat(2,1fr)'}
        gap="8px">
        <Button leftIcon={<ArrowUpIcon boxSize={3} />} variant="solid" height="44px" fontSize="12px" onClick={onSend}>
          Send
        </Button>
        <Button
          leftIcon={<ArrowDownIcon boxSize={3} />}
          variant="keycapSecondary"
          height="44px"
          fontSize="12px"
          onClick={onReceive}>
          Receive
        </Button>
        {onSwap && !noSwap && (
          <Button
            leftIcon={<RepeatIcon boxSize={3} />}
            variant="keycapSecondary"
            height="44px"
            fontSize="12px"
            onClick={onSwap}>
            Swap
          </Button>
        )}
      </Box>

      {/* Address — hairline row, not a boxed pill (§0). */}
      <Box px={2} pb={3} flexShrink={0}>
        {loadingAddress ? (
          <Flex justify="flex-start">
            <Spinner size="xs" />
          </Flex>
        ) : address ? (
          <>
            <Text className="kk-eyebrow" mb={2}>
              Address
            </Text>
            <Flex align="center" gap={2} py={2} borderTop="1px solid" borderBottom="1px solid" borderColor="kk.line">
              <Text fontFamily="mono" fontSize="12.5px" color="kk.dim" flex={1} minW={0} isTruncated>
                {formatAddr(address)}
              </Text>
              <IconButton
                icon={hasCopied ? <CheckIcon boxSize={2.5} /> : <CopyIcon boxSize={2.5} />}
                aria-label="Copy address"
                size="xs"
                variant="ghost"
                color={hasCopied ? 'kk.good' : 'kk.faint'}
                onClick={handleCopy}
              />
              <IconButton
                icon={<ExternalLinkIcon boxSize={2.5} />}
                aria-label="View on explorer"
                size="xs"
                variant="ghost"
                color="kk.faint"
                onClick={handleOpenExplorer}
              />
            </Flex>
          </>
        ) : null}
      </Box>

      {/* Sites allowed to read the Hive account name (revocable). */}
      {asset.networkId === 'hive:beeab0de' && (
        <Box px={2} pb={2} flexShrink={0}>
          <HiveConnectedSites />
        </Box>
      )}

      {/* Hive account breakdown — HP, savings, rewards, delegation, RC. HP is
          staked HIVE (not a receive target), so it lives here, not in Receive. */}
      {asset.hiveHoldings && (
        <Box px={2} pb={2} flexShrink={0}>
          <Box bg="kk.surface" border="1px solid" borderColor="kk.line" borderRadius="12px" p={3}>
            <Text className="kk-eyebrow" mb={2}>
              Hive account
            </Text>
            <VStack align="stretch" spacing={1.5}>
              {hiveHoldingRows(asset.hiveHoldings).map(([label, value], i) => (
                <Flex key={i} justify="space-between" align="center">
                  <Text fontSize="xs" color="kk.dim">
                    {label}
                  </Text>
                  <Text fontSize="xs" color="kk.text" className="mono">
                    {value}
                  </Text>
                </Flex>
              ))}
            </VStack>
          </Box>
        </Box>
      )}

      {/* Tab Bar — Tokens / Activity. flex grows to fill everything below the
          hero so the list reaches the bottom edge (no trailing empty band). */}
      <Box flex={1} minH={0} px={2}>
        <Tabs variant="unstyled" size="sm" display="flex" flexDirection="column" h="100%">
          {/* Underline indicator, not filled pills (design: Dashboard tabs).
              A selected pill competed with the keycaps directly above it. */}
          <TabList
            mb={1}
            flexShrink={0}
            borderBottom="1px solid"
            borderColor="kk.line"
            sx={{ '& button': { position: 'relative', top: '1px' } }}>
            {!isUtxoNetwork && (
              <Tab
                width="96px"
                height="36px"
                px={0}
                fontSize="13px"
                fontWeight={500}
                color="kk.faint"
                _selected={{ color: 'kk.text', borderBottom: '1px solid', borderColor: 'kk.accent' }}>
                Tokens
              </Tab>
            )}
            <Tab
              width="96px"
              height="36px"
              px={0}
              fontSize="13px"
              fontWeight={500}
              color="kk.faint"
              _selected={{ color: 'kk.text', borderBottom: '1px solid', borderColor: 'kk.accent' }}>
              Activity
              {events.length > 0 && (
                <Text as="span" className="mono" ml={1.5} fontSize="11px" color="kk.faint">
                  {events.length}
                </Text>
              )}
            </Tab>
          </TabList>
          <TabPanels flex={1} minH={0} overflowY="auto">
            {/* Tokens Tab — hidden on chains that don't support tokens
                (currently UTXO). Both the Tab and its TabPanel are dropped
                together so Chakra's positional indexing stays in sync. */}
            {!isUtxoNetwork && (
              <TabPanel p={0}>
                <Tokens
                  key={asset.networkId + ':' + address}
                  asset={{ ...asset, address }}
                  networkId={asset.networkId}
                />
              </TabPanel>
            )}

            {/* Activity Tab */}
            <TabPanel p={0}>
              {eventsLoading ? (
                <Flex justify="center" py={6}>
                  <Spinner size="md" color="kk.accent" />
                </Flex>
              ) : events.length > 0 ? (
                <VStack align="stretch" spacing={2}>
                  {events.map((event: any) => {
                    const isSend = event.type === 'send' || event.method?.includes('send');
                    const txid = event.txid && typeof event.txid === 'object' ? event.txid.txid : event.txid;
                    const explorerUrl = txid ? getExplorerTxUrl(asset.networkId, txid) : null;

                    return (
                      <Flex
                        key={event.id}
                        bg="kk.surface"
                        borderRadius="lg"
                        px={3}
                        py={2}
                        align="center"
                        cursor={explorerUrl ? 'pointer' : 'default'}
                        _hover={explorerUrl ? { bg: 'kk.surfaceHi' } : {}}
                        onClick={() => explorerUrl && window.open(explorerUrl, '_blank')}
                        border="1px solid"
                        borderColor="kk.line">
                        <Box
                          w="32px"
                          h="32px"
                          borderRadius="full"
                          bg={isSend ? 'red.900' : 'green.900'}
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          mr={3}
                          flexShrink={0}>
                          {isSend ? (
                            <ArrowUpIcon boxSize={3} color="kk.bad" />
                          ) : (
                            <ArrowDownIcon boxSize={3} color="kk.good" />
                          )}
                        </Box>
                        <Box flex={1} minW={0}>
                          <Flex align="center" gap={2}>
                            <Text fontSize="sm" fontWeight="medium" color="kk.text">
                              {isSend ? 'Sent' : 'Transaction'}
                            </Text>
                            <Badge
                              fontSize="0.5rem"
                              bg={event.blockHeight ? 'kk.good' : 'kk.warn'}
                              color="kk.bg2"
                              variant="subtle">
                              {event.blockHeight ? 'Confirmed' : 'Pending'}
                            </Badge>
                          </Flex>
                          <Text fontSize="xs" color="kk.dim">
                            {event.timestamp ? formatDistanceToNow(new Date(event.timestamp)) + ' ago' : 'Unknown'}
                          </Text>
                        </Box>
                        {explorerUrl && <ExternalLinkIcon boxSize={3} color="kk.faint" flexShrink={0} />}
                      </Flex>
                    );
                  })}
                </VStack>
              ) : (
                <VStack align="center" py={6} spacing={2}>
                  <Text fontSize="sm" color="kk.dim">
                    No recent activity
                  </Text>
                  {address && (
                    <Button
                      size="xs"
                      variant="ghost"
                      color="kk.accent"
                      rightIcon={<ExternalLinkIcon />}
                      onClick={handleOpenExplorer}>
                      View on Explorer
                    </Button>
                  )}
                </VStack>
              )}
            </TabPanel>
          </TabPanels>
        </Tabs>
      </Box>
    </Flex>
  );
};

// Renders a crypto amount with up to 8 decimals of precision. The integer and
// first 4 decimals read at full size; decimals 5–8 ("dust") render smaller and
// dimmer, so a headline balance stays scannable while sub-0.0001 precision is
// still legible at a glance. Trailing-zero dust is trimmed (0.5 → "0.5000", not
// "0.50000000"). Meant to sit inside a <Text>: the spans inherit its font and
// color; only the dust shrinks and fades.
const DustAmount = ({ value }: { value: number }) => {
  const [intPart, frac = ''] = (Number.isFinite(value) ? value : 0).toFixed(8).split('.');
  const head = frac.slice(0, 4);
  const dust = frac.slice(4).replace(/0+$/, '');
  return (
    <>
      {intPart}.{head}
      {dust && (
        <Box as="span" fontSize="0.7em" opacity={0.5}>
          {dust}
        </Box>
      )}
    </>
  );
};

// Network badge shown next to a native asset whose gas token differs from its
// host chain (e.g. "Ethereum  ◦on Base"). The glyph is AssetIcon's deterministic
// monogram keyed on the network name, so it reads as an intentional branded mark
// rather than a generic dot.
const NetworkBadge = ({ name }: { name: string }) => (
  <Flex
    align="center"
    gap={1}
    pl="3px"
    pr={2}
    py="2px"
    borderRadius="full"
    bg="kk.surface"
    border="1px solid"
    borderColor="kk.line">
    <AssetIcon symbol={name} size={12} />
    <Text fontSize="9px" color="kk.dim" fontWeight={600} letterSpacing="0.04em">
      on {name}
    </Text>
  </Flex>
);

// Passive indicator shown next to the asset name on the Tron asset page —
// tells the user Tron dApps use the TronLink protocol (which KeepKey
// implements). Not a link; TronLink is an unaffiliated wallet.
const TronLinkBadge = () => (
  <Flex
    alignItems="center"
    gap={1}
    px={1.5}
    py={0.5}
    borderRadius="full"
    bg="rgba(47,94,252,0.14)"
    border="1px solid"
    borderColor="rgba(47,94,252,0.36)">
    <Flex w="10px" h="10px" borderRadius="full" bg="#2f5efc" alignItems="center" justifyContent="center" flexShrink={0}>
      <TronLinkGlyph size={6} />
    </Flex>
    <Text fontSize="9px" color="#8fa9ff" letterSpacing="0.06em" fontWeight={600} textTransform="uppercase">
      TronLink
    </Text>
  </Flex>
);

// Minimal TronLink mark — triangle/paper-plane silhouette in white.
const TronLinkGlyph = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path
      d="M4.5 5.5L19.5 11.2c.6.24.6 1.1 0 1.34l-6.6 2.64-2.64 6.6c-.24.6-1.1.6-1.34 0L3.18 6.84c-.24-.6.36-1.2.96-.96l.36.12z"
      fill="white"
    />
  </svg>
);

export default AssetDetail;
