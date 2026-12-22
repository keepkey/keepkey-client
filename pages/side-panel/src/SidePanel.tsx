import { RequestIssue } from './approval/RequestIssue';
import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { watchPanelWallet, type PanelConnection } from './panelWallet';
import {
  useDisclosure,
  Flex,
  Text,
  Box,
  IconButton,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  Spinner,
  Button,
  Drawer,
  DrawerOverlay,
  DrawerContent,
  DrawerHeader,
  DrawerBody,
  useToast,
} from '@chakra-ui/react';
import { ArrowUpIcon, ArrowDownIcon, ChevronLeftIcon, CloseIcon, RepeatIcon, WarningIcon } from '@chakra-ui/icons';
import { withErrorBoundary, withSuspense, pickPendingEvent } from '@extension/shared';
import { archiveRequest } from './approval/archiveRequest';
import { requestStorage } from '@extension/storage';

import Connect from './components/Connect';
import Loading from './components/Loading';
import Balances from './components/Balances';
import { usePortfolio } from './components/usePortfolio';
import { SpinningDevice } from './components/SpinningDevice';
import History from './components/History';
import Settings from './components/Settings';
import { Transfer } from './components/Transfer';
import { Receive } from './components/Receive';
import {
  matchesSelection,
  selectionKey,
  type AssetSelection,
  type PanelContextMessage,
} from './components/addressDisplay';
import Swap from './swap/Swap';
import AssetDetail from './components/AssetDetail';
import NetworkAccountHeader from './components/NetworkAccountHeader';
import PortfolioChart, { usePortfolioView } from './components/v2/PortfolioChart';
import Transaction from './approval/Transaction';

// Events older than this are dropped on load — an abandoned-tab pending
// Retain queued and visible requests through the full approval budget.
const MAX_EVENT_AGE_MS = 40 * 60_000;

// Drawers and modals open below the sticky header, which floats above them.
// Its height isn't fixed (the chain/account sub-bar only shows once paired),
// so it is measured at runtime and published on :root — modals portal out to
// <body>, outside any element we could scope the variable to.
const HEADER_HEIGHT = 'var(--kk-header-h)';

// Page drawers run without Chakra's focus lock (see the Asset Detail drawer),
// and that lock is what moved focus into a drawer on open and back to the
// trigger on close. Without it focus stayed on the trigger behind the overlay:
// Escape (handled inside the drawer) did nothing and Enter re-fired the
// trigger. The drawer's portal mounts a frame after isOpen flips, hence rAF.
// `isOpen` must mean "open and in the DOM": the approval takeover unmounts the
// drawers while their disclosure stays open, and the drawer has to be focused
// again when it remounts. Layout effect so the trigger is read before the page
// body turns inert, which takes focus off it.
const useDrawerFocus = (isOpen: boolean) => {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const trigger = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => ref.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      trigger?.focus();
    };
  }, [isOpen]);
  return ref;
};

const SidePanel = () => {
  const [connection, setConnection] = useState<PanelConnection | null>({
    keepkeyState: null,
    deviceLocked: false,
    devicePresent: false,
  });
  const [addressMismatch, setAddressMismatch] = useState(false);
  useLayoutEffect(
    () =>
      watchPanelWallet((next, mismatch) => {
        // Drop the entire wallet tree (including portal drawers and QR codes)
        // before another state=5 can arrive in the same React batch. The
        // worker owns the refresh. Wait for its status before reading again.
        if (next === null) {
          flushSync(() => {
            if (mismatch) setAddressMismatch(true);
            setConnection(null);
          });
        } else setConnection(next);
      }),
    [],
  );

  const caution = addressMismatch ? (
    <Flex role="alert" align="center" gap={2} py={2} px={3} bg="kk.surface" color="kk.warn" borderRadius="md">
      <WarningIcon />
      <Text fontSize="sm" flex={1}>
        <strong>Address mismatch.</strong> Do not use the previous address. Check your wallet and compare a fresh
        address on KeepKey.
      </Text>
      <IconButton
        aria-label="Dismiss address warning"
        size="sm"
        variant="ghost"
        icon={<CloseIcon />}
        onClick={() => setAddressMismatch(false)}
      />
    </Flex>
  ) : null;
  if (connection === null) {
    return (
      <Flex direction="column" align="center" justify="center" h="100vh" gap={3} role="status">
        {caution}
        <Spinner color="kk.accent" />
        <Text>Updating wallet…</Text>
      </Flex>
    );
  }
  return <WalletPanel {...connection} caution={caution} />;
};

const WalletPanel = ({
  keepkeyState,
  deviceLocked,
  devicePresent,
  caution,
}: PanelConnection & { caution: React.ReactNode }) => {
  const wallet = usePortfolio(keepkeyState === 5);
  const view = usePortfolioView();
  // A row preview is local and never changes the wallet or the dApp provider.
  const [previewNetwork, setPreviewNetwork] = useState<string>();
  const { balances, loading: balancesInitialLoading, portfolio } = wallet;
  const [transactionContext, setTransactionContext] = useState<any>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<AssetSelection | null>(null);
  const selectionRequest = useRef(0);
  // Preserve the source asset and account when opening Swap from asset detail.
  const [swapFrom, setSwapFrom] = useState<AssetSelection | null>(null);
  const [pendingEvent, setPendingEvent] = useState<any | null>(null);
  // "Add blockchain" picker takeover — lifted out of <Balances> so the home
  // button and dashboard-hiding logic can see it. Keeping it inside Balances
  // meant SidePanel kept rendering the donut/balance/Send-Receive block on
  // top of the picker, and the home button couldn't reset it.
  const [showAddBlockchain, setShowAddBlockchain] = useState(false);

  const toast = useToast();

  // Disclosures for drawers/modals
  const { isOpen: isSettingsOpen, onOpen: onSettingsOpen, onClose: onSettingsClose } = useDisclosure();
  const { isOpen: isSendOpen, onOpen: onSendOpen, onClose: onSendClose } = useDisclosure();
  const { isOpen: isReceiveOpen, onOpen: onReceiveOpen, onClose: onReceiveClose } = useDisclosure();
  const { isOpen: isSwapOpen, onOpen: onSwapOpen, onClose: onSwapClose } = useDisclosure();
  const { isOpen: isAssetDetailOpen, onOpen: onAssetDetailOpen, onClose: onAssetDetailClose } = useDisclosure();
  // Page drawers that are open and in the DOM (see useDrawerFocus), in JSX order.
  const drawersOpen: Record<string, boolean> = {
    assetDetail: isAssetDetailOpen && !pendingEvent,
    send: isSendOpen && !pendingEvent,
    receive: isReceiveOpen && !pendingEvent,
    swap: isSwapOpen && !pendingEvent,
  };
  const assetDetailRef = useDrawerFocus(drawersOpen.assetDetail);
  const sendRef = useDrawerFocus(drawersOpen.send);
  const receiveRef = useDrawerFocus(drawersOpen.receive);
  const swapRef = useDrawerFocus(drawersOpen.swap);
  const anyDrawerOpen = isAssetDetailOpen || isSendOpen || isReceiveOpen || isSwapOpen;

  // Drawers stack: Asset Detail opens Send / Receive over itself, and the
  // header's chain picker (live over every drawer) opens Asset Detail over the
  // others. Each drawer's portal mounts when it opens, so the last one opened
  // is on top; drawers remounting together after the approval takeover mount
  // in JSX order. Without the focus trap Tab would reach a covered drawer's
  // controls, so every open drawer but the top one is inert. Adjusted during
  // render, not in an effect, so a drawer stops being inert in the same commit
  // that closes the one above it, before useDrawerFocus refocuses its trigger.
  const [drawerStack, setDrawerStack] = useState<string[]>([]);
  const nextDrawerStack = [
    ...drawerStack.filter(id => drawersOpen[id]),
    ...Object.keys(drawersOpen).filter(id => drawersOpen[id] && !drawerStack.includes(id)),
  ];
  if (nextDrawerStack.join() !== drawerStack.join()) setDrawerStack(nextDrawerStack);
  const coveredDrawerProps = (id: string) => ({
    inert: nextDrawerStack.slice(0, -1).includes(id) ? '' : undefined,
  });

  // Publishes the sticky header's height for HEADER_HEIGHT. The element is held
  // in state (callback ref) so the observer re-attaches when the header
  // remounts after a pending dApp approval takeover.
  const [headerEl, setHeaderEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!headerEl) return;
    const observer = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--kk-header-h', `${headerEl.offsetHeight}px`);
    });
    observer.observe(headerEl);
    return () => observer.disconnect();
  }, [headerEl]);

  // The worker commits the asset before resolving a provider. Only a
  // committed selection can be opened, even for read-only actions.
  const selectAsset = async (asset: AssetSelection, action: 'detail' | 'receive' | 'send') => {
    if (!asset) return;
    const request = ++selectionRequest.current;
    setPreviewNetwork(undefined);
    setSelectedAsset(null);
    let reply;
    try {
      reply = await chrome.runtime.sendMessage({ type: 'SET_ASSET_CONTEXT', asset, forReceive: action === 'receive' });
    } catch {
      // The worker may have restarted before storing the selection.
    }
    if (request !== selectionRequest.current) return;
    const committed = reply?.error ? reply.assetContext : reply;
    const ready = matchesSelection(asset, committed);
    if (!ready || reply?.error) {
      toast({
        title: "Couldn't switch network",
        description: reply?.error,
        status: ready && action !== 'send' ? 'warning' : 'error',
        isClosable: true,
      });
    }
    if (!ready) {
      onAssetDetailClose();
      onSendClose();
      onReceiveClose();
      return;
    }
    setSelectedAsset(committed);
    if (action === 'receive') onReceiveOpen();
    if (action === 'send' && !reply?.error) onSendOpen();
    if (action === 'detail' && !isReceiveOpen) {
      if (isSendOpen) onSendClose();
      onAssetDetailOpen();
    }
  };
  const handleAssetSelect = (asset: AssetSelection) => {
    void selectAsset(asset, 'detail');
  };

  // Handle closing asset detail — clear context so header returns to branding
  const handleAssetDetailClose = () => {
    selectionRequest.current++;
    onAssetDetailClose();
    setSelectedAsset(null);
    chrome.runtime.sendMessage({ type: 'CLEAR_ASSET_CONTEXT' });
  };

  // Shield-badge "home" action — collapse any open drawers and clear context
  // so the user lands back on the Balances view.
  const handleGoHome = () => {
    selectionRequest.current++;
    setPreviewNetwork(undefined);
    if (isAssetDetailOpen) handleAssetDetailClose();
    if (isSendOpen) onSendClose();
    if (isReceiveOpen) onReceiveClose();
    if (isSwapOpen) onSwapClose();
    if (transactionContext) setTransactionContext(null);
    if (showAddBlockchain) setShowAddBlockchain(false);
    setSelectedAsset(null);
  };

  // Handle global send action
  const handleGlobalSend = () => {
    void selectAsset(portfolio.sendAsset, 'send');
  };

  // Receive is available for enabled native assets even when there are no
  // holdings. Never reopen the previous wallet address after a failed switch.
  const handleGlobalReceive = () => {
    void selectAsset(portfolio.receiveAssets[0], 'receive');
  };

  // A global action has no parent asset page. Drop its display context
  // when returning Home without switching the dApp provider.
  const closeAction = (close: () => void) => {
    selectionRequest.current++;
    close();
    if (!isAssetDetailOpen) {
      setSelectedAsset(null);
      setPreviewNetwork(undefined);
    }
  };

  // Send/Receive from asset detail drawer
  const handleAssetSend = () => {
    onSendOpen();
  };

  const handleAssetReceive = () => {
    // Solana is loaded separately from the account batch. Re-resolve the
    // selection on this click, even if Detail opened before prefetch finished.
    if (selectedAsset?.networkId.startsWith('solana:')) {
      void selectAsset(selectedAsset, 'receive');
      return;
    }
    onReceiveOpen();
  };

  const handleAssetSwap = () => {
    setSwapFrom(selectedAsset);
    handleAssetDetailClose();
    onSwapOpen();
  };

  const refreshBalances = async () => {
    try {
      setIsRefreshing(true);
      if (keepkeyState === 5) {
        await wallet.refresh();
        return;
      }
      const response = await chrome.runtime.sendMessage({ type: 'ON_START', foreground: true });
      if (response?.error)
        toast({ title: 'Couldn’t load balances', description: response.error, status: 'error', isClosable: true });
    } catch {
      toast({ title: 'Couldn’t load balances', status: 'error', isClosable: true });
    } finally {
      setIsRefreshing(false);
    }
  };

  // Subscribe to requestStorage so any dApp-triggered approval request shown
  // here takes over the panel as an overlay. Abandoned events beyond the age
  // window are evicted on load so a stuck request can't wedge the UI.
  const fetchPendingEvent = useCallback(async () => {
    try {
      const events = (await requestStorage.getEvents()) || [];
      // Stored state decides what shows (KEEPKEY-192): a request waiting for a
      // decision wins; an approved one shows as in progress; a finished one
      // (txid / failure) only until a newer request arrives — then it moves to
      // history instead of coming back later as a "new" card.
      const pick = pickPendingEvent(events as any[], Date.now(), MAX_EVENT_AGE_MS);
      for (const ev of pick.expired) void requestStorage.removeEventById(ev.id);
      for (const ev of pick.superseded) {
        void archiveRequest(ev.id).catch(e => console.warn('SidePanel: could not archive finished event', e));
      }
      setPendingEvent(pick.show ?? null);
    } catch (e) {
      console.error('SidePanel: fetchPendingEvent failed', e);
      setPendingEvent(null);
    }
  }, []);

  useEffect(() => {
    fetchPendingEvent();
    const unsubscribe = requestStorage.subscribe?.(() => {
      fetchPendingEvent();
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [fetchPendingEvent]);

  // Listen for external asset context updates (e.g. dApp wallet_addEthereumChain)
  useEffect(() => {
    const messageListener = (message: PanelContextMessage, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id || sender.tab) return;
      if (message.type === 'TRANSACTION_CONTEXT_UPDATED' && message.id) {
        setTransactionContext(message.id);
      }
      if (message.type === 'ASSET_CONTEXT_UPDATED' && message.assetContext?.networkId) {
        const ctx = message.assetContext;
        // Pass the full context through. The old projection dropped
        // accountIndex, pubkeys, contractAddress, decimals, balances —
        // anything the asset-detail / send / receive flows read to
        // stay consistent with the rest of the sidebar. Fill in the
        // display-required fields with sensible fallbacks when the
        // context was minimally populated.
        const asset = {
          ...ctx,
          caip: ctx.caip || ctx.networkId,
          name: ctx.name || ctx.networkId,
          symbol: ctx.symbol || ctx.nativeCurrency?.symbol || '',
          icon: ctx.icon || '',
          address: ctx.address || '',
        };
        // Update the selected-asset state so an already-open drawer
        // reflects the new context, but DON'T auto-open. This listener
        // fires on every SET_ASSET_CONTEXT — including our own header
        // auto-default sync on cold start and dApp-triggered chain
        // switches — and users shouldn't have a drawer surface
        // unprompted. Explicit opens go through handleAssetSelect
        // (asset list / header click), which both setSelectedAsset
        // AND onAssetDetailOpen.
        setSelectedAsset(asset);
      }
      if (message.type === 'ASSET_CONTEXT_CLEARED') {
        setSelectedAsset(null);
      }
    };

    chrome.runtime.onMessage.addListener(messageListener);
    return () => {
      chrome.runtime.onMessage.removeListener(messageListener);
    };
  }, []);

  const renderContent = () => {
    if (transactionContext) {
      return (
        <>
          <Flex mb={2}>
            <IconButton
              icon={<ChevronLeftIcon boxSize={5} />}
              aria-label="Back"
              variant="ghost"
              size="sm"
              onClick={() => setTransactionContext(null)}
            />
            <Text fontWeight="semibold" ml={2} alignSelf="center">
              Activity
            </Text>
          </Flex>
          <History transactionContext={transactionContext} />
        </>
      );
    }

    switch (keepkeyState) {
      case 0:
      case 1:
      case 2:
      case 3:
        return <Loading setIsConnecting={setIsConnecting} keepkeyState={keepkeyState} />;
      case 4:
        return <Connect setIsConnecting={setIsConnecting} />;
      case 6:
        return (
          <Flex direction="column" align="center" justify="center" minH="300px" gap={3} textAlign="center">
            <Text fontSize="lg" fontWeight="semibold">
              Vault connected
            </Text>
            <Text fontSize="sm" color="kk.dim">
              Load your wallet when you are ready. KeepKey will ask for your PIN if needed.
            </Text>
            <Button onClick={refreshBalances} isLoading={isRefreshing}>
              Load wallet
            </Button>
          </Flex>
        );
      case 5:
        return (
          <Balances
            onPreview={view.mode === 'device' ? setPreviewNetwork : undefined}
            wallet={wallet}
            onRefresh={refreshBalances}
            refreshing={isRefreshing}
            onSelectAsset={handleAssetSelect}
            showAddBlockchain={showAddBlockchain}
            setShowAddBlockchain={setShowAddBlockchain}
          />
        );
      default:
        return (
          <Flex direction="column" justifyContent="center" alignItems="center" height="100%" minH="300px">
            <Box mb={4}>
              <SpinningDevice scale={0.46} durationSeconds={10} label="KEEPKEY" />
            </Box>
            <Text fontSize="xl" fontWeight="bold" textAlign="center" mb={1} color="white">
              Welcome to KeepKey
            </Text>
            <Text fontSize="sm" color="whiteAlpha.600" mb={5} textAlign="center">
              Your hardware wallet, in the browser
            </Text>
            <Button
              variant="outline"
              size="lg"
              onClick={refreshBalances}
              isLoading={isRefreshing}
              disabled={isRefreshing}
              px={8}
              borderRadius="xl"
              _hover={{ transform: 'scale(1.02)' }}
              transition="all 0.2s">
              {isRefreshing ? <Spinner size="md" color="white" /> : 'Get Started'}
            </Button>
            <Box mt={6} opacity={0.25}>
              <img src="/logo_vertical.svg" alt="KeepKey" style={{ maxWidth: '80px' }} />
            </Box>
          </Flex>
        );
    }
  };

  // Pending dApp approval takes over the panel. We intentionally skip rendering
  // the usual header/balances below so the user can't accidentally navigate
  // while an approval is live — matches the old popup's singular-focus UX.
  if (pendingEvent) {
    return (
      <Flex direction="column" width="100%" height="100vh" bg="kk.bg" overflowY="auto" p={4}>
        {caution}
        {/* Each approval owns transient UI state (device prompt, error, txid page).
            Force a fresh instance when the queue advances so a completed send's
            txid screen cannot cover the next request (for example Uniswap's
            Permit2 typed-data signature immediately after token approval). */}
        <Transaction
          key={pendingEvent.id}
          event={pendingEvent}
          reloadEvents={fetchPendingEvent}
          onDismiss={fetchPendingEvent}
        />
      </Flex>
    );
  }

  return (
    <Flex direction="column" width="100%" height="100vh">
      {/* Sticky header — floats above drawers */}
      <Box
        ref={setHeaderEl}
        position="sticky"
        top={0}
        zIndex={1500}
        bg="kk.bg"
        borderBottom="1px solid"
        borderColor="kk.line"
        px={4}
        pt={4}
        pb={2}
        flexShrink={0}
        overflow="visible">
        {caution}
        <NetworkAccountHeader
          // Receive has its own account and script choices. A second
          // selector here could show a different account from the QR.
          showSelection={!isReceiveOpen && (isSendOpen || isAssetDetailOpen)}
          excludedNetworks={portfolio.excluded}
          keepkeyState={keepkeyState}
          deviceLocked={deviceLocked}
          devicePresent={devicePresent}
          isRefreshing={isRefreshing}
          onSettingsOpen={onSettingsOpen}
          onHome={handleGoHome}
          onRefresh={refreshBalances}
          onSelectNetwork={handleAssetSelect}
        />
      </Box>

      {/* Scrollable body below header. Inert while a page drawer covers it:
          without the drawers' focus trap, Tab would otherwise walk into the
          balance rows and dashboard buttons behind the overlay. (Spread
          because React 18's types don't declare `inert` yet.) */}
      <Flex direction="column" flex={1} overflowY="auto" px={4} pb={4} {...{ inert: anyDrawerOpen ? '' : undefined }}>
        {/* Render enabled accounts as soon as the catalog is ready, while
            balances load independently. Receive does not require a price. */}
        {keepkeyState === 5 && !transactionContext && !showAddBlockchain && (
          <Box mb={3}>
            <PortfolioChart
              view={view}
              followCursor={!anyDrawerOpen && !isSettingsOpen}
              networkId={previewNetwork ?? selectedAsset?.networkId}
              balances={balances}
              total={wallet.balanceError && portfolio.total === 0 ? null : portfolio.total}
              loading={balancesInitialLoading}
            />

            <Box display="grid" gridTemplateColumns="repeat(3,1fr)" gap="8px" mt="16px">
              <Button
                leftIcon={<ArrowUpIcon />}
                variant="solid"
                height="44px"
                fontSize="12px"
                onClick={handleGlobalSend}
                isDisabled={!portfolio.sendAsset}>
                Send
              </Button>
              <Button
                leftIcon={<RepeatIcon />}
                variant="keycapSecondary"
                height="44px"
                fontSize="12px"
                onClick={() => {
                  setSwapFrom(null);
                  onSwapOpen();
                }}>
                Swap
              </Button>
              <Button
                leftIcon={<ArrowDownIcon />}
                variant="keycapSecondary"
                height="44px"
                fontSize="12px"
                onClick={handleGlobalReceive}
                isDisabled={!portfolio.receiveAssets.length}>
                Receive
              </Button>
            </Box>
          </Box>
        )}

        {/* Main content */}
        <Box flex={1}>{renderContent()}</Box>
      </Flex>

      {/* Asset Detail Drawer — no title bar: the sticky NetworkAccountHeader
          above already shows which network/account is active, so a second
          "Ethereum" header would duplicate context. A small back button floats
          over the body to preserve the close affordance.
          Every page drawer runs without Chakra's focus trap and scroll lock
          (trapFocus / blockScrollOnMount off): the header's chain/account
          sheets render above the drawer, and a focus trap would steal their
          search field while the scroll lock swallowed their wheel scroll.
          useDrawerFocus still moves focus in on open and back on close.
          useInert is off too, or the drawer would aria-hide the header along
          with the page; the page body is made inert instead. */}
      <Drawer
        isOpen={isAssetDetailOpen}
        placement="bottom"
        onClose={handleAssetDetailClose}
        size="full"
        trapFocus={false}
        blockScrollOnMount={false}
        useInert={false}>
        <DrawerOverlay bg="blackAlpha.800" />
        <DrawerContent
          ref={assetDetailRef}
          {...coveredDrawerProps('assetDetail')}
          bg="kk.bg"
          h={`calc(100vh - ${HEADER_HEIGHT})`}
          mt={HEADER_HEIGHT}>
          <DrawerBody p={0} position="relative">
            <IconButton
              aria-label="Close asset"
              icon={<ChevronLeftIcon boxSize={5} />}
              variant="ghost"
              size="sm"
              onClick={handleAssetDetailClose}
              position="absolute"
              top={2}
              left={2}
              zIndex={2}
            />
            <Box pt={10} px={4} pb={4} h="full">
              {selectedAsset && (
                <AssetDetail
                  deviceView={view.mode === 'device'}
                  followCursor={isAssetDetailOpen && !isSendOpen && !isReceiveOpen && !isSwapOpen && !isSettingsOpen}
                  asset={selectedAsset}
                  balances={balances}
                  onSend={handleAssetSend}
                  onReceive={handleAssetReceive}
                  onSwap={handleAssetSwap}
                />
              )}
            </Box>
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      {/* Settings Modal */}
      <Modal isOpen={isSettingsOpen} onClose={onSettingsClose} size="xl" scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent mt={HEADER_HEIGHT} maxH={`calc(85vh - ${HEADER_HEIGHT})`}>
          <ModalHeader>
            <Text fontSize="lg" fontWeight="bold" textAlign="center">
              Settings
            </Text>
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Settings />
          </ModalBody>
        </ModalContent>
      </Modal>

      {/* Send Drawer */}
      <Drawer
        isOpen={isSendOpen}
        placement="bottom"
        onClose={() => closeAction(onSendClose)}
        size="full"
        trapFocus={false}
        blockScrollOnMount={false}
        useInert={false}>
        <DrawerOverlay bg="blackAlpha.800" />
        <DrawerContent
          ref={sendRef}
          {...coveredDrawerProps('send')}
          bg="kk.bg"
          h={`calc(100vh - ${HEADER_HEIGHT})`}
          mt={HEADER_HEIGHT}>
          <DrawerHeader borderBottomWidth="1px" borderColor="whiteAlpha.200" py={3}>
            <Flex align="center" w="full">
              <IconButton
                aria-label="Go back"
                icon={<ChevronLeftIcon boxSize={6} />}
                variant="ghost"
                size="sm"
                onClick={() => closeAction(onSendClose)}
                mr={2}
              />
              <Text fontWeight="semibold" fontSize="lg">
                Send
              </Text>
            </Flex>
          </DrawerHeader>
          <DrawerBody>
            {selectedAsset && <Transfer key={selectionKey(selectedAsset)} expectedAsset={selectedAsset} />}
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      {/* Receive Drawer */}
      <Drawer
        isOpen={isReceiveOpen}
        placement="bottom"
        onClose={() => closeAction(onReceiveClose)}
        size="full"
        trapFocus={false}
        blockScrollOnMount={false}
        useInert={false}>
        <DrawerOverlay bg="blackAlpha.800" />
        <DrawerContent
          ref={receiveRef}
          {...coveredDrawerProps('receive')}
          bg="kk.bg"
          h={`calc(100vh - ${HEADER_HEIGHT})`}
          mt={HEADER_HEIGHT}>
          <DrawerBody p={0} position="relative">
            <IconButton
              aria-label="Close receive"
              icon={<ChevronLeftIcon boxSize={5} />}
              variant="ghost"
              size="sm"
              onClick={() => closeAction(onReceiveClose)}
              position="absolute"
              top={2}
              left={2}
              zIndex={2}
            />
            <Box pt={10} h="full">
              <Receive
                expectedAsset={selectedAsset}
                onClose={() => closeAction(onReceiveClose)}
                balances={portfolio.receiveAssets}
                devicePresent={devicePresent}
              />
            </Box>
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      {/* Swap Drawer — native swap UI (faithful port of the BEX design); the Swap
          component provides its own back/close affordance. */}
      <Drawer
        isOpen={isSwapOpen}
        placement="bottom"
        onClose={onSwapClose}
        size="full"
        trapFocus={false}
        blockScrollOnMount={false}
        useInert={false}>
        <DrawerOverlay bg="blackAlpha.800" />
        <DrawerContent
          ref={swapRef}
          {...coveredDrawerProps('swap')}
          bg="kk.bg"
          h={`calc(100vh - ${HEADER_HEIGHT})`}
          mt={HEADER_HEIGHT}>
          <DrawerBody p={0}>
            <Swap
              onClose={onSwapClose}
              initialFrom={swapFrom}
              balances={balances}
              balancesLoading={balancesInitialLoading}
            />
          </DrawerBody>
        </DrawerContent>
      </Drawer>
    </Flex>
  );
};

export default withErrorBoundary(
  withSuspense(SidePanel, <div>Loading...</div>),
  <Flex minH="100vh" p={4} bg="kk.bg">
    <RequestIssue context="panel" error={null} onClose={() => window.location.reload()} />
  </Flex>,
);
