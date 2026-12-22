import React, { useEffect, useState } from 'react';
import EvmTransaction from './evm';
import UtxoTransaction from './utxo';
import OtherTransaction from './other';
import TendermintTransaction from './tendermint';
import ChainNotEnabledCard from './ChainNotEnabledCard';
import { approvalStorage, requestStorage } from '@extension/storage';
import { Flex, Spinner, Alert, AlertIcon } from '@chakra-ui/react';
import { archiveRequest } from './archiveRequest';
import { RequestIssue } from './RequestIssue';
import AwaitingApproval from './AwaitingApproval';
import { isSolanaTwoStepTransfer } from './SolanaTransferSteps';
import TxidPage from './TxidPage';
import sendSoundFile from '../assets/sounds/send.mp3';
import { initialApprovalView } from '@extension/shared';

// Function to request asset context from background script
const requestAssetContext = () => {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: 'GET_ASSET_CONTEXT' }, response => {
      if (chrome.runtime.lastError) {
        return reject(chrome.runtime.lastError);
      }
      resolve(response);
    });
  });
};

const Transaction = ({
  event,
  reloadEvents,
  onDismiss,
}: {
  event: any;
  reloadEvents: () => void;
  onDismiss: () => void;
}) => {
  // Start from the stored state, not a blank card: a reopened panel must show
  // an approved request as in progress and a sent one as sent (KEEPKEY-192).
  const [initialView] = useState(() => initialApprovalView(event ?? { id: '' }));
  const [transactionType, setTransactionType] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(initialView.mode === 'txid' ? initialView.txHash : null);
  const [awaitingDeviceApproval, setAwaitingDeviceApproval] = useState<boolean>(initialView.mode === 'in_progress');
  const [transactionInProgress, setTransactionInProgress] = useState<boolean>(false);
  const [liveIssue, setLiveIssue] = useState<{ error: unknown; kind?: string; code?: number } | null>(null);
  const stored = initialApprovalView(event ?? { id: '' });
  const issue =
    liveIssue ?? (stored.mode === 'failed' ? { error: stored.error, kind: stored.errorKind, code: undefined } : null);
  const [showTxidPage, setShowTxidPage] = useState<boolean>(initialView.mode === 'txid');
  const [assetContext, setAssetContext] = useState<any>(null); // Local state for asset context
  const [explorerUrl, setExplorerUrl] = useState<string | null>(
    initialView.mode === 'txid' && event?.explorerTxLink ? event.explorerTxLink + initialView.txHash : null,
  );
  const [showRefreshWarning, setShowRefreshWarning] = useState<boolean>(false);

  // Some approved requests don't touch the device at all (config-only
  // flows like wallet_addEthereumChain — the background stores the RPC,
  // switches the web3 provider, then emits signature_complete straight
  // away). Showing the "Please approve on your KeepKey" overlay for
  // these flashes a wrong instruction at the user before the dismiss
  // fires. Track them as a distinct state with a less alarming copy.
  const NO_DEVICE_STEP_TYPES = new Set(['wallet_addEthereumChain']);
  const hasDeviceStep = !NO_DEVICE_STEP_TYPES.has(event?.type);

  // Tell the background this card is on screen: its approval clock starts
  // now, not when the dApp queued the request.
  useEffect(() => {
    if (!event?.id) return;
    try {
      chrome.runtime.sendMessage({ action: 'approval_shown', eventId: event.id }).catch?.(() => {});
    } catch (e) {
      console.warn('approval_shown not delivered:', e);
    }
  }, [event?.id]);

  // Fetch the assetContext on component mount
  useEffect(() => {
    requestAssetContext()
      .then((context: any) => {
        setAssetContext(context); // Set asset context state
      })
      .catch((error: any) => {
        console.error('Failed to fetch asset context:', error);
      });
  }, []);

  useEffect(() => {
    // Explorer URL is now provided directly in the transaction_complete message
    // No need to construct it here
  }, []);

  const cancelRequest = () => {
    chrome.runtime.sendMessage({ type: 'RESET_APP' }, response => {
      if (response?.success) {
        console.log('Sidebar reset successfully');
      } else {
        console.error('Failed to reset the app:', response?.error);
      }
    });

    setShowRefreshWarning(true);
  };

  const handleResponse = async (decision: 'accept' | 'reject', reviewingChanges = false) => {
    try {
      chrome.runtime.sendMessage({ action: 'eth_sign_response', response: { decision, eventId: event.id } });

      if (decision === 'reject') {
        await requestStorage.removeEventById(event.id);
        reloadEvents();
      } else if (decision === 'accept') {
        if (reviewingChanges) {
          setTransactionInProgress(true);
        } else if (hasDeviceStep) {
          setAwaitingDeviceApproval(true);
        } else {
          // Config-only flow (e.g. wallet_addEthereumChain). No device
          // prompt; show the generic in-progress spinner instead so the
          // user sees acknowledgement while the background finishes
          // writing the chain and emits signature_complete, which will
          // dismiss the overlay via onDismiss.
          setTransactionInProgress(true);
        }
      }
    } catch (error) {
      console.error('Error handling response:', error);
    }
  };

  useEffect(() => {
    const handleMessage = (message: any) => {
      // A preflight error without an event ID must never replace another
      // request’s approval. Legacy completion notifications may be unscoped.
      if (message?.action === 'transaction_error' && !message.eventId) return;
      if (message?.eventId && message.eventId !== event.id) return;
      if (message.action === 'transaction_complete') {
        // Play success sound after device signs transaction
        try {
          const sendSound = new Audio(sendSoundFile);
          sendSound.play();
        } catch (e) {
          console.error('Error playing sound:', e);
        }

        setShowTxidPage(true);
        setTxHash(message.txHash); // Set the txHash from the event

        // Set explorer URL if provided in the message
        if (message.explorerTxLink && message.txHash) {
          const finalUrl = message.explorerTxLink + message.txHash;
          setExplorerUrl(finalUrl);
        }

        setAwaitingDeviceApproval(false);
        setTransactionInProgress(false);
      } else if (message.action === 'signature_complete') {
        // Play success sound after device signs message
        try {
          const sendSound = new Audio(sendSoundFile);
          sendSound.play();
        } catch (e) {
          console.error('Error playing sound:', e);
        }

        // For signatures (not transactions), clean up and dismiss the overlay
        console.log('Signature complete, dismissing approval overlay');
        setAwaitingDeviceApproval(false);
        setTransactionInProgress(false);

        // Remove the event from storage and dismiss overlay
        requestStorage
          .removeEventById(event.id)
          .then(() => {
            setTimeout(() => {
              onDismiss();
            }, 500);
          })
          .catch((error: any) => {
            console.error('Error removing event:', error);
            setTimeout(() => {
              onDismiss();
            }, 500);
          });
      } else if (message.action === 'transaction_error') {
        // Handle live and restored errors identically. A local Reject already
        // removes its own event, whereas a Desktop refusal leaves this card.
        setLiveIssue({ error: message.error ?? message.e, kind: message.kind, code: message.code });
        setAwaitingDeviceApproval(false);
        setTransactionInProgress(false);
      }
    };

    chrome.runtime.onMessage.addListener(handleMessage);

    return () => {
      chrome.runtime.onMessage.removeListener(handleMessage);
    };
  }, [event.id]);

  useEffect(() => {
    if (event?.networkId) {
      if (event.networkId.includes('eip155')) {
        setTransactionType('evm');
      } else {
        switch (event.chain) {
          case 'bitcoin':
          case 'bitcoincash':
          case 'dogecoin':
          case 'litecoin':
          case 'dash':
          case 'zcash':
            setTransactionType('utxo');
            break;
          case 'cosmos':
          case 'thorchain':
          case 'osmosis':
          case 'mayachain':
            setTransactionType('tendermint');
            break;
          case 'ripple':
            setTransactionType('other');
            break;
          case 'solana':
            setTransactionType('other');
            break;
          case 'ton':
            setTransactionType('other');
            break;
          case 'tron':
            setTransactionType('other');
            break;
          case 'hive':
            setTransactionType('other');
            break;
          case 'monero':
          case 'zcash-shielded':
            setTransactionType('other');
            break;
          default:
            setTransactionType('unknown');
        }
      }
    }
  }, [event]);

  const handleCloseTab = async () => {
    if (txHash) {
      try {
        const updatedEvent = { ...event, status: 'approval', txHash };
        await requestStorage.removeEventById(event.id);
        await approvalStorage.addEvent(updatedEvent);
        reloadEvents();
        onDismiss();
      } catch (error) {
        console.error('Error closing tab and storing event:', error);
      }
    }
  };

  const handleCancel = async () => {
    if (event.jupiterZ) {
      // Only stop this order. A request already submitted must settle.
      chrome.runtime.sendMessage({ type: 'CANCEL_JUPITERZ', eventId: event.id }).catch(() => {});
      return;
    }
    try {
      await archiveRequest(event.id);
    } catch {
      // A restart would hide a request whose result has not reached history.
      setLiveIssue({ error: 'Could not save request history', kind: 'interrupted' });
      return;
    }
    cancelRequest();
    setAwaitingDeviceApproval(false);
    setTransactionInProgress(false);
    reloadEvents();
  };

  const renderTransaction = () => {
    console.log('transactionType:', transactionType);
    switch (transactionType) {
      case 'evm':
        // Keyed here, not on <Transaction>: per-request state (fee choice,
        // sign-in ack) resets between queued requests, while this component's
        // in-flight state (device prompt, TxidPage) survives a new request.
        return (
          <EvmTransaction
            key={event.id}
            transaction={event}
            reloadEvents={reloadEvents}
            handleResponse={handleResponse}
          />
        );
      case 'tendermint':
        return <TendermintTransaction transaction={event} handleResponse={handleResponse} />;
      case 'utxo':
        return <UtxoTransaction transaction={event} handleResponse={handleResponse} />;
      case 'other':
        return <OtherTransaction key={event.id} transaction={event} handleResponse={handleResponse} />;
      default:
        return <div>Unknown Transaction Type {transactionType}</div>;
    }
  };

  // Info-only "chain not enabled" surface — no approval flow, just lets
  // the user see why nothing happened after a dApp wallet_switchEthereumChain
  // and points them at Chainlist. The 4902 has already gone back to the
  // dApp by the time this renders.
  if (event?.type === 'chain_not_enabled') {
    return <ChainNotEnabledCard event={event} onDismiss={onDismiss} />;
  }

  if (issue) {
    // Closing an outcome must not reload Chrome’s service worker or cancel
    // other pending approvals. Preserve a known transaction ID for history.
    const dismissIssue = async () => {
      await archiveRequest(event.id);
      onDismiss();
    };
    return (
      <RequestIssue
        {...issue}
        kind={
          event.status === 'confirmation_unknown' || event.errorKind === 'broadcast_unknown'
            ? 'broadcast_unknown'
            : (issue.kind ?? event.errorKind)
        }
        siteUrl={event.siteUrl}
        networkId={event.networkId}
        method={event.type}
        txid={event.txid || event.txHash}
        onClose={dismissIssue}
      />
    );
  }

  if (showTxidPage && txHash) {
    // Show the txid page if the transaction is complete
    // explorerUrl is optional - TxidPage can handle it being undefined
    return (
      <TxidPage txHash={txHash} explorerUrl={explorerUrl || ''} networkId={event?.networkId} onClose={handleCloseTab} />
    );
  }

  // The first decision about changed fees or allowance only requests a fresh report.
  // Keep the device instructions for the decision that actually signs.
  if (transactionInProgress) {
    return (
      <Flex direction="column" justify="center" align="center" height="60vh" gap={4}>
        <Spinner size="xl" thickness="4px" color="teal.300" />
        <p style={{ color: 'rgba(255,255,255,0.7)', textAlign: 'center' }}>
          {hasDeviceStep
            ? 'Checking changes with KeepKey Desktop…'
            : event?.type === 'wallet_addEthereumChain'
              ? 'Saving network configuration…'
              : 'Processing…'}
        </p>
      </Flex>
    );
  }

  return (
    <div>
      {!awaitingDeviceApproval && renderTransaction()}

      {awaitingDeviceApproval && (
        <AwaitingApproval
          onCancel={handleCancel}
          twoStep={isSolanaTwoStepTransfer(event)}
          order={event.jupiterZ}
          sending={event.type === 'solana_signAndSendTransaction'}
        />
      )}

      {showRefreshWarning && (
        <Alert status="warning" mt={4}>
          <AlertIcon />
          <p>You must refresh the dApp page to reconnect your wallet.</p>
        </Alert>
      )}
    </div>
  );
};

export default Transaction;
