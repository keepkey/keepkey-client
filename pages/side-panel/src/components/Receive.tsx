import { Box, Button, Flex, Text, Spinner, VStack, useToast, IconButton, Image } from '@chakra-ui/react';
import { CopyIcon, CheckIcon, ChevronDownIcon } from '@chakra-ui/icons';
import React, { useEffect, useState } from 'react';
import { loadReceiveQr } from './receiveQr';
import BottomSheet from './v2/BottomSheet';
import { getChainDisplayName } from './chainDisplay';
import { AssetIcon } from './AssetIcon';
import {
  addressForRow,
  deriveReceiveAddress,
  matchesSelection,
  receiveRow,
  selectionKey,
  type AssetSelection,
  type PanelContextMessage,
} from './addressDisplay';
import type { ChainAsset } from './portfolio';
import { ShowAddress } from './ShowAddress';

type ReceiveAsset = ChainAsset & { contractAddress?: string };

interface ReceiveProps {
  onClose: () => void;
  balances?: ReceiveAsset[];
  devicePresent: boolean;
  expectedAsset: AssetSelection | null;
}

// A selection change disposes every callback belonging to the previous
// asset, including token reads and address derivations that are still running.
export function Receive(props: ReceiveProps) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const listener = (message: PanelContextMessage, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id || sender.tab) return;
      if (message?.type === 'ASSET_CONTEXT_UPDATED' || message?.type === 'ASSET_CONTEXT_CLEARED') {
        setRevision(previous => previous + 1);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  const key = revision + selectionKey(props.expectedAsset);
  return <ReceiveContent key={key} {...props} />;
}

function ReceiveContent({ balances = [], devicePresent, expectedAsset }: ReceiveProps) {
  const [isAssetSheetOpen, setIsAssetSheetOpen] = useState(false);
  const [assetContext, setAssetContext] = useState<any>(null);
  const [pubkeyContext, setPubkeyContext] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState('');
  const [mismatched, setMismatched] = useState<Set<string>>(() => new Set());
  const [addressByNote, setAddressByNote] = useState<Record<string, string>>({});
  const toast = useToast();
  const pubkeys: any[] = assetContext?.pubkeys ?? [];
  const addressForPubkey = (row: any) => addressForRow(assetContext?.networkId, row, addressByNote[row?.note]);
  const selectedAddress = addressForPubkey(pubkeyContext);
  const unsafe = mismatched.has(selectedAddress);

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const [ctx, account] = await Promise.all([
          chrome.runtime.sendMessage({ type: 'GET_ASSET_CONTEXT' }),
          chrome.runtime.sendMessage({ type: 'GET_PUBKEY_CONTEXT' }),
        ]);
        if (!current || !expectedAsset || !matchesSelection(expectedAsset, ctx?.assets)) return;
        const asset = ctx.assets;
        setAssetContext(asset);
        const selected = receiveRow(asset, account?.pubkeyContext);
        if (!selected) return;
        setPubkeyContext(selected);
        if (asset.networkId.startsWith('bip122:')) {
          // Several BTC accounts use the same script type. Resolve by note
          // and only display the selected row's address as results arrive.
          for (const row of asset.pubkeys ?? []) {
            if (!row.note) continue;
            void deriveReceiveAddress(asset.networkId, row).then(address => {
              if (current && address) setAddressByNote(prev => ({ ...prev, [row.note]: address }));
            });
          }
        }
      } catch {
        if (current) setAssetContext(null);
      } finally {
        if (current) setLoading(false);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [expectedAsset]);

  const handleAccountSelect = (pubkey: any) => {
    if (!pubkeys.includes(pubkey)) return;
    setCopied('');
    setPubkeyContext(pubkey);
  };

  const copyToClipboard = async () => {
    if (!selectedAddress || unsafe) return;
    try {
      await navigator.clipboard.writeText(selectedAddress);
      setCopied(selectedAddress);
      toast({ title: 'Address copied', status: 'success', duration: 2000, isClosable: true });
      setTimeout(() => setCopied(''), 2000);
    } catch {
      toast({ title: 'Could not copy address', status: 'error', duration: 2000, isClosable: true });
    }
  };

  // Format address with ellipsis
  const formatAddress = (address: string) => {
    if (!address) return '';
    if (address.length <= 16) return address;
    return `${address.slice(0, 8)}...${address.slice(-8)}`;
  };

  const SCRIPT_TYPE_LABELS: Record<string, string> = {
    p2pkh: 'Legacy',
    'p2sh-p2wpkh': 'Segwit',
    p2wpkh: 'Native Segwit',
    p2tr: 'Taproot',
  };

  // Build a label like "Account 0 · Native Segwit" so multiple pubkeys for
  // the same account (BTC has up to 3 — legacy / segwit / native segwit)
  // don't all read as bare "Account 0".
  const getAddressType = (pubkey: any, index: number) => {
    if (!pubkey) return `Account ${index}`;

    let accountNum: number | string | null = pubkey.accountIndex ?? null;
    if (accountNum === null && pubkey.note) {
      const match = pubkey.note.match(/account\s*(\d+)/i);
      if (match) accountNum = match[1];
    }
    if (accountNum === null && Array.isArray(pubkey.addressNList) && pubkey.addressNList.length >= 3) {
      // 3rd segment is the account index, hardened (≥ 0x80000000) for UTXO.
      const seg = pubkey.addressNList[2];
      accountNum = typeof seg === 'number' ? (seg >= 0x80000000 ? seg - 0x80000000 : seg) : null;
    }
    if (accountNum === null) accountNum = index;

    const rawScriptType = assetContext?.networkId?.startsWith('bip122:') && (pubkey.script_type || pubkey.scriptType);
    const stLabel = rawScriptType ? SCRIPT_TYPE_LABELS[rawScriptType.toLowerCase()] : null;
    return stLabel ? `Account ${accountNum} · ${stLabel}` : `Account ${accountNum}`;
  };

  if (loading) {
    return (
      <Flex align="center" justify="center" minHeight="200px">
        <Spinner size="lg" color="kk.accent" />
      </Flex>
    );
  }

  // A successful write emits ASSET_CONTEXT_UPDATED, remounting this view
  // with only the new network's addresses. Never carry a prior QR forward.
  const handleTokenSelect = async (token: ReceiveAsset) => {
    setLoading(true);
    // A balance can belong to a different account from the one being
    // viewed. Only the current wallet selection can supply account fields.
    const account = token.networkId === assetContext?.networkId ? pubkeyContext : undefined;
    const merged =
      token === assetContext
        ? token
        : {
            ...token,
            address: addressForRow(token.networkId, account) || undefined,
            pubkey: undefined,
            pubkeys: undefined,
            balance: undefined,
            balances: undefined,
            valueUsd: undefined,
            accountIndex: account?.accountIndex,
            note: account?.note,
            script_type: account?.script_type,
          };
    try {
      const response = await chrome.runtime.sendMessage({ type: 'SET_ASSET_CONTEXT', asset: merged, forReceive: true });
      if (matchesSelection(merged, response?.assetContext ?? response)) return;
    } catch {
      // A missing reply cannot establish which account to display.
    }
    setAssetContext(null);
    setLoading(false);
  };

  const picker =
    balances.length > 0 &&
    (() => {
      // Dedup by CAIP so tokens that share a ticker but live on different
      // chains (or different contracts within the same chain) don't
      // collapse. Deduping by `symbol` alone let e.g. bridged vs native
      // USDC collapse into one entry and could land a user on a QR for the
      // wrong asset.
      const keyFor = (t: Partial<ReceiveAsset>): string =>
        t.caip || `${t.networkId || ''}|${t.contractAddress || ''}|${t.symbol || ''}`;
      const seen = new Set<string>();
      const uniqueTokens = balances.reduce((acc: ReceiveAsset[], token) => {
        const k = keyFor(token);
        if (!seen.has(k)) {
          seen.add(k);
          acc.push(token);
        }
        return acc;
      }, []);

      return (
        <Box w="full">
          <Flex
            as="button"
            type="button"
            aria-label="Choose receive asset"
            onClick={() => setIsAssetSheetOpen(true)}
            w="full"
            alignItems="center"
            gap={3}
            py={3}
            px={1}
            borderBottom="1px solid"
            borderColor="kk.lineHi"
            background="transparent"
            cursor="pointer"
            textAlign="left"
            _hover={{ bg: 'kk.bg2' }}>
            <AssetIcon src={assetContext?.icon} symbol={assetContext?.symbol} size={28} />
            <Box flex={1} minW={0}>
              <Text fontSize="14px" fontWeight={500} color="kk.text" isTruncated>
                {assetContext?.name || 'Choose asset'}
              </Text>
              <Text fontSize="11px" color="kk.faint" className="mono" mt="2px" isTruncated>
                {assetContext?.symbol}
                {assetContext?.networkId ? ` · ${getChainDisplayName(assetContext.networkId)}` : ''}
              </Text>
            </Box>
            <ChevronDownIcon color="kk.faint" />
          </Flex>

          <BottomSheet isOpen={isAssetSheetOpen} title="Receive on" onClose={() => setIsAssetSheetOpen(false)}>
            {uniqueTokens.map(token => {
              const chainName = getChainDisplayName(token.networkId);
              const isSelected = keyFor(token) === keyFor(assetContext || {});
              return (
                <Flex
                  as="button"
                  type="button"
                  textAlign="left"
                  aria-pressed={isSelected}
                  key={keyFor(token)}
                  alignItems="center"
                  gap={3}
                  width="100%"
                  px={2}
                  py={3}
                  borderRadius="10px"
                  cursor="pointer"
                  _hover={{ bg: 'kk.surfaceHi' }}
                  onClick={() => {
                    handleTokenSelect(token);
                    setIsAssetSheetOpen(false);
                  }}>
                  <AssetIcon src={token.icon} symbol={token.symbol} size={28} />
                  <Box flex={1} minW={0}>
                    <Text fontSize="14px" fontWeight={500} color={isSelected ? 'kk.accent' : 'kk.text'} isTruncated>
                      {token.name}
                    </Text>
                    {/* Chain qualifier is what makes these rows distinct:
                            native ETH on Ethereum / Arbitrum / Optimism / Base
                            shares a name, ticker and logo (§5). */}
                    <Text fontSize="11px" color="kk.faint" className="mono" mt="2px" isTruncated>
                      {token.symbol}
                      {chainName && chainName !== 'Unknown' ? ` · ${chainName}` : ''}
                    </Text>
                  </Box>
                  {isSelected && <CheckIcon boxSize={3} color="kk.accent" />}
                </Flex>
              );
            })}
          </BottomSheet>
        </Box>
      );
    })();

  // A cold Desktop cache can lack an account even on a supported chain.
  // Keep the selector usable, without showing a QR or a previous address.
  if (!assetContext || !pubkeyContext) {
    return (
      <VStack spacing={4} align="stretch" p={4}>
        {picker}
        <Box role="status" py={6} textAlign="center">
          <Text fontWeight={600}>Address unavailable</Text>
          <Text mt={2} color="kk.dim" fontSize="sm">
            {expectedAsset?.networkId.startsWith('solana:')
              ? 'Connect and unlock your KeepKey in Desktop, then try again to load this Solana address.'
              : 'Open this account in KeepKey Desktop, then try again or choose another asset.'}
          </Text>
        </Box>
        {assetContext && (
          <Button variant="outline" onClick={() => handleTokenSelect(assetContext)}>
            Try again
          </Button>
        )}
      </VStack>
    );
  }

  return (
    <VStack spacing={4} align="stretch" p={4} h="full" overflowY="auto">
      {picker}

      {unsafe ? (
        <Text color="kk.bad" role="alert">
          Address mismatch. Do not use this address.
        </Text>
      ) : selectedAddress ? (
        <ReceiveQr key={selectedAddress} address={selectedAddress} logo={assetContext.icon} />
      ) : (
        <Text color="kk.dim" role="status">
          No address available yet. Check the selected account.
        </Text>
      )}

      {/* Address type — a segmented row, not a dropdown (design: Receive).
          One UTXO account has up to three script types; laying them out flat
          shows which are available and which is active without a tap, and
          removes the third popover on this screen. BTC ships seven paths
          across four accounts, which a row can't hold — past three they
          stack as a list with each address. */}
      {pubkeys.length > 1 && pubkeys.length <= 3 && (
        <Box
          w="full"
          display="grid"
          gridTemplateColumns={`repeat(${Math.min(pubkeys.length, 3)},1fr)`}
          borderTop="1px solid"
          borderColor="kk.line">
          {pubkeys.map((pubkey, index) => {
            const addr = addressForPubkey(pubkey);
            const isActive = !!selectedAddress && selectedAddress === addr;
            return (
              <Box
                as="button"
                key={pubkey.note || index}
                onClick={() => handleAccountSelect(pubkey)}
                height="40px"
                border={0}
                borderTop="1px solid"
                borderColor={isActive ? 'kk.accent' : 'transparent'}
                mt="-1px"
                background="transparent"
                color={isActive ? 'kk.text' : 'kk.faint'}
                fontSize="12px"
                fontWeight={500}
                textAlign="left"
                cursor="pointer"
                transition="color .15s ease, border-color .15s ease">
                {getAddressType(pubkey, index)}
              </Box>
            );
          })}
        </Box>
      )}
      {pubkeys.length > 3 && (
        <Box w="full" borderTop="1px solid" borderColor="kk.line">
          {pubkeys.map((pubkey, index) => {
            const addr = addressForPubkey(pubkey);
            const isActive = !!selectedAddress && selectedAddress === addr;
            return (
              <Box
                as="button"
                key={pubkey.note || index}
                onClick={() => handleAccountSelect(pubkey)}
                display="block"
                w="full"
                py={2}
                px={1}
                border={0}
                borderBottom="1px solid"
                borderColor="kk.line"
                background={isActive ? 'kk.surface' : 'transparent'}
                textAlign="left"
                cursor="pointer"
                _hover={{ bg: 'kk.surfaceHi' }}>
                <Text fontSize="12px" fontWeight={500} color={isActive ? 'kk.text' : 'kk.faint'}>
                  {getAddressType(pubkey, index)}
                </Text>
                <Text className="mono" fontSize="12px" color={isActive ? 'kk.text' : 'kk.dim'}>
                  {addr ? formatAddress(addr) : '…'}
                </Text>
              </Box>
            );
          })}
        </Box>
      )}

      {/* Address */}
      <Box w="full">
        <Flex
          align="center"
          justify="space-between"
          gap={2}
          py={3}
          borderTop="1px solid"
          borderBottom="1px solid"
          borderColor="kk.line">
          <Box flex={1} minW={0}>
            <Text className="kk-eyebrow" mb={2}>
              {pubkeyContext ? getAddressType(pubkeyContext, pubkeys.indexOf(pubkeyContext)) : 'Select an account'}
            </Text>
            <Text className="mono" fontSize="12.5px" color="kk.text" wordBreak="break-all" lineHeight={1.5} dir="ltr">
              {selectedAddress}
            </Text>
          </Box>
        </Flex>
        <Flex gap={2} align="center" mt={3} justify="flex-end">
          {selectedAddress && (
            <ShowAddress
              networkId={assetContext.networkId}
              row={pubkeyContext}
              address={selectedAddress}
              accountLabel={getAddressType(pubkeyContext, pubkeys.indexOf(pubkeyContext))}
              onMismatch={address => setMismatched(previous => new Set(previous).add(address))}
              devicePresent={devicePresent}
            />
          )}
          <IconButton
            aria-label="Copy address"
            icon={copied && copied === selectedAddress ? <CheckIcon /> : <CopyIcon />}
            variant="ghost"
            color={copied && copied === selectedAddress ? 'kk.good' : 'kk.dim'}
            isDisabled={!selectedAddress || unsafe}
            size="md"
            onClick={copyToClipboard}
          />
        </Flex>
      </Box>

      {/* Warning */}
      <Text fontSize="xs" color="kk.faint" textAlign="center">
        Only send {assetContext?.symbol} to this address. Sending other assets may result in permanent loss.
      </Text>
    </VStack>
  );
}

function ReceiveQr({ address, logo }: { address: string; logo?: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => loadReceiveQr(address, logo, setSrc, () => setFailed(true)), [address, logo]);
  if (!src && failed) return <Text color="kk.warn">QR code unavailable</Text>;
  return (
    <Flex bg="white" p={4} borderRadius="xl" boxShadow="lg" alignSelf="center" align="center" justify="center">
      {src ? <Image src={src} alt="Receive address QR code" boxSize="200px" /> : <Spinner color="black" />}
    </Flex>
  );
}

export default Receive;
