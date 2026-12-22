import { RequestIssue } from '../RequestIssue';
import { Button, Card, Flex, Spinner, Stack, Tabs, TabList, TabPanels, Tab, TabPanel, Divider } from '@chakra-ui/react';
import React, { useEffect, useState } from 'react';
import { requestStorage } from '@extension/storage';

import RequestDetailsCard from './RequestDetailsCard';
import RequestDataCard from './RequestDataCard';
//@ts-ignore
import CoinControl from './CoinControlCard';
import RequestMethodCard from './RequestMethodCard';
import ProjectInfoCard from './ProjectInfoCard';

const triggerTransactionContextUpdate = (transactionId: string) => {
  chrome.runtime.sendMessage({ type: 'TRANSACTION_CONTEXT_UPDATED', id: transactionId }, response => {
    if (response?.success) {
      console.log(`Transaction context updated for ID: ${transactionId}`);
    } else {
      console.error('Failed to update transaction context:', response?.error);
    }
  });
};

export function UtxoTransaction({ transaction: initialTransaction, handleResponse }: any) {
  const [transaction, setTransaction] = useState(initialTransaction);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const handleMessage = (message: any) => {
      if (message?.eventId && message.eventId !== transaction.id) return;
      if (message.action === 'utxo_build_tx') {
        setTimeout(async () => {
          await fetchTransactionData(transaction.id);
        }, 1000);
      } else if (message.action === 'utxo_build_tx_error') {
        setErrorMessage(message.error || 'Could not prepare transfer');
        setIsLoading(false);
      }
    };

    chrome.runtime.onMessage.addListener(handleMessage);

    return () => {
      chrome.runtime.onMessage.removeListener(handleMessage);
    };
  }, [transaction.id]);

  const fetchTransactionData = async (id: string) => {
    const tag = ' | fetchTransactionData | ';
    try {
      const data = await requestStorage.getEventById(id);
      console.log(tag, 'data: ', data);
      if (data && data.unsignedTx) {
        setTransaction(data);
        setIsLoading(false);
      }
    } catch (error: any) {
      setErrorMessage('Error loading transaction: ' + error.message);
      setIsLoading(false);
    }
  };

  const handleReload = () => {
    setIsLoading(true);
    fetchTransactionData(transaction.id);
    triggerTransactionContextUpdate(transaction.id);
  };

  if (errorMessage) {
    return (
      <RequestIssue
        error={errorMessage}
        networkId={transaction.networkId}
        method={transaction.type}
        siteUrl={transaction.siteUrl}
        onClose={() => handleResponse('reject')}
      />
    );
  }

  if (isLoading) {
    return (
      <Flex direction="column" alignItems="center" justifyContent="center" height="100vh">
        <Card padding="4" boxShadow="lg" borderRadius="md">
          <Flex direction="column" alignItems="center">
            <Spinner size="xl" />

            <p>Transaction ID: {transaction.id}</p>
            {/*<Button mt={4} onClick={() => fetchTransactionData(transaction.id)}>*/}
            {/*  Update*/}
            {/*</Button>*/}
            <Button mt={4} onClick={handleReload}>
              View in Sidebar
            </Button>
          </Flex>
        </Card>
      </Flex>
    );
  }

  return (
    <Flex direction="column" alignItems="center">
      <Card padding="4" boxShadow="lg" borderRadius="md" width="100%" maxWidth="600px">
        <Stack>
          <ProjectInfoCard transaction={transaction} />
          <Divider />
          <RequestMethodCard transaction={transaction} />
          <Divider />
          {/* KeepKey Desktop built this tx, fee included: Basic shows that fee. */}
          <Tabs>
            <TabList>
              <Tab>Basic</Tab>
              <Tab>Raw</Tab>
            </TabList>

            <TabPanels>
              <TabPanel>
                <RequestDetailsCard transaction={transaction} />
              </TabPanel>
              <TabPanel>
                <RequestDataCard transaction={transaction} />
              </TabPanel>
            </TabPanels>
          </Tabs>
          <Divider />
          <Flex justifyContent="center" alignItems="center">
            <Button variant="solid" onClick={() => handleResponse('accept')} mr={2}>
              Approve
            </Button>
            <Button variant="keycapSecondary" onClick={() => handleResponse('reject')}>
              Reject
            </Button>
          </Flex>
        </Stack>
      </Card>
    </Flex>
  );
}

export default UtxoTransaction;
