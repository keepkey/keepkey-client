import { IssueNotice } from '../RequestIssue';
import React, { useState, useEffect, Fragment } from 'react';

import {
  FormControl,
  RadioGroup,
  Radio,
  Text,
  Alert,
  Button,
  AlertTitle,
  Box,
  Switch,
  Heading,
  Input,
  Spinner,
  Badge,
  InputGroup,
  InputLeftAddon,
} from '@chakra-ui/react';
import { requestStorage } from '@extension/storage';
const TAG = ' | RequestFeeCard | ';

const requestFeeData = () => {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: 'GET_GAS_ESTIMATE' }, response => {
      if (chrome.runtime.lastError) {
        return reject(chrome.runtime.lastError);
      }
      resolve(response);
    });
  });
};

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

// const updateEventById = async (id, updatedTransaction) => {
//   return new Promise((resolve, reject) => {
//     chrome.runtime.sendMessage(
//       { type: 'UPDATE_EVENT_BY_ID', payload: { id, updatedEvent: updatedTransaction } },
//       response => {
//         if (chrome.runtime.lastError) {
//           return reject(chrome.runtime.lastError);
//         }
//         resolve(response);
//       },
//     );
//   });
// };

const hexToDecimal = (hex: any) => {
  return parseInt(hex, 16);
};

const decimalToHex = (decimal: any) => {
  return '0x' + BigInt(decimal).toString(16);
};

// Mainnet gas is routinely sub-1-gwei now — integer-gwei math
// (Math.floor / BigInt division) zeroes every option. Keep fees as
// decimal-gwei strings for display and convert via float math.
const weiToGwei = (wei: any) => {
  const gwei = Number(wei) / 1e9;
  if (gwei >= 10) return Math.round(gwei).toString();
  return parseFloat(gwei.toPrecision(3)).toString();
};

const gweiToWei = (gwei: any) => BigInt(Math.round(parseFloat(gwei) * 1e9));

const RequestFeeCard = ({ transaction }: any) => {
  const [selectedFee, setSelectedFee] = useState('');
  const [customFee, setCustomFee] = useState('');
  const [dappProvidedFee, setDappProvidedFee] = useState(false);
  const [displayFee, setDisplayFee] = useState('');
  const [feeWarning, setFeeWarning] = useState(false);
  const [isEIP1559, setIsEIP1559] = useState(false);
  const [fees, setFees] = useState({
    dappSuggested: '',
    low: '',
    medium: '',
    high: '',
  });
  const [loading, setLoading] = useState(true);
  const [feeError, setFeeError] = useState('');
  const [usdFee, setUsdFee] = useState('');
  const [assetContext, setAssetContext] = useState<any>(null);

  const gasLimit = transaction.request.gasLimit ? hexToDecimal(transaction.request.gasLimit) : 21000;

  useEffect(() => {
    const fetchAssetContext = async () => {
      try {
        const context: any = await requestAssetContext();
        console.log('RequestFeeCard - Full asset context:', context);
        console.log('RequestFeeCard - Assets:', context?.assets);
        console.log('RequestFeeCard - Price USD:', context?.assets?.priceUsd);
        setAssetContext(context.assets);
      } catch (error) {
        console.error('Error fetching asset context:', error);
      }
    };
    fetchAssetContext();
  }, []);

  const calculateUsdValue = (gweiFee: any) => {
    if (!assetContext || !assetContext.priceUsd) {
      console.error('assetContext: ', assetContext);
      console.error('Missing Price Data for Native gas asset!');
      return '0.00';
    }

    const feeInETH = parseFloat(gweiFee) * gasLimit * 1e-9;
    const feeInUSD = feeInETH * parseFloat(assetContext.priceUsd);
    return feeInUSD.toFixed(2);
  };

  const getFee = async () => {
    const tag = TAG + ' | getFee | ';
    setLoading(true);
    setFeeError('');
    try {
      const feeData: any = await requestFeeData();
      console.log(tag, ' feeData: ', feeData);

      // Background responds { error } when every RPC failed — don't feed
      // that (or a null gasPrice) into BigInt.
      if (!feeData || feeData.error || feeData.gasPrice == null) {
        throw new Error(feeData?.error || 'No gas price returned from RPC');
      }

      // feeData.gasPrice appears to already be in wei (not gwei)
      const networkGasPriceWei = BigInt(feeData.gasPrice);
      console.log(tag, ' feeData: ', feeData);
      console.log(tag, ' networkGasPriceWei: ', networkGasPriceWei);

      // Calculate low, medium, and high gas prices in wei
      const lowGasPriceWei = (networkGasPriceWei * BigInt(80)) / BigInt(100); // 80%
      const mediumGasPriceWei = networkGasPriceWei;
      const highGasPriceWei = (networkGasPriceWei * BigInt(120)) / BigInt(100); // 120%
      console.log(tag, ' lowGasPriceWei: ', lowGasPriceWei);
      console.log(tag, ' mediumGasPriceWei: ', mediumGasPriceWei);
      console.log(tag, ' highGasPriceWei: ', highGasPriceWei);

      const feeSettings = {
        dappSuggested: fees.dappSuggested,
        low: weiToGwei(lowGasPriceWei),
        medium: weiToGwei(mediumGasPriceWei),
        high: weiToGwei(highGasPriceWei),
      };
      console.log(tag, ' feeSettings: ', feeSettings);
      setFees(feeSettings);

      setFeeWarning(false);
    } catch (e) {
      console.error('Error fetching fee data:', e);
      setFeeError((e as any)?.message || 'Failed to fetch fee data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const isEthereumMainnet = transaction.networkId === 'eip155:1';
    setIsEIP1559(isEthereumMainnet);

    // Fees already on the request only count as "dApp provided" when WE
    // didn't write them there — handleUpdateTransaction persists fees to
    // storage, which reloads this component with its own values echoed
    // back. Without the marker the card flipped into dApp-suggested mode
    // on its own write and looped forever (write → storage reload → new
    // transaction prop → refetch → write).
    const dappSuppliedFees =
      !transaction.feeSetByWallet &&
      (transaction.request.maxPriorityFeePerGas || transaction.request.maxFeePerGas || transaction.request.gasPrice);

    if (!dappSuppliedFees) {
      if (!fees.medium) getFee();
      setDappProvidedFee(false);
      setSelectedFee(prev => prev || 'medium');
    } else {
      const dappGasPrice = BigInt(hexToDecimal(transaction.request.gasPrice || '0x0'));
      const dappGasPriceGwei = weiToGwei(dappGasPrice);

      setDappProvidedFee(true);
      setFees(prevFees => ({
        ...prevFees,
        dappSuggested: dappGasPriceGwei,
      }));

      if (!fees.medium) {
        getFee();
      }

      setSelectedFee(prev => prev || 'dappSuggested');
    }
  }, [transaction, assetContext]);

  useEffect(() => {
    let feeInGwei = '';
    if (selectedFee === 'custom') {
      feeInGwei = customFee;
    } else {
      feeInGwei = fees[selectedFee as keyof typeof fees] || '';
    }

    setDisplayFee(feeInGwei);

    if (feeInGwei) {
      console.log('feeInGwei: ', feeInGwei);
      const feeInUsd = calculateUsdValue(feeInGwei);
      console.log('feeInUsd: ', feeInUsd);

      setUsdFee(feeInUsd);
    } else {
      setUsdFee('');
    }

    if (feeInGwei && selectedFee !== 'custom') {
      handleUpdateTransaction(feeInGwei);
    }
  }, [selectedFee, customFee, fees, assetContext]);

  const handleFeeChange = (value: any) => {
    setSelectedFee(value);
  };

  const handleCustomFeeChange = (event: any) => {
    setCustomFee(event.target.value);
  };

  const handleSubmit = () => {
    const feeInGwei = selectedFee === 'custom' ? customFee : fees[selectedFee as keyof typeof fees];
    handleUpdateTransaction(feeInGwei);
  };

  const handleUpdateTransaction = async (feeInGwei: any) => {
    if (!Number.isFinite(parseFloat(feeInGwei)) || parseFloat(feeInGwei) <= 0) return;
    let selectedFeeData: any = {};
    if (isEIP1559) {
      const baseFeeInWei = gweiToWei(feeInGwei);
      const priorityFeeInWei = BigInt(2 * 1e9);
      const maxFeeInWei = baseFeeInWei + priorityFeeInWei;

      selectedFeeData = {
        maxFeePerGas: decimalToHex(maxFeeInWei),
        maxPriorityFeePerGas: decimalToHex(priorityFeeInWei),
      };

      // No-op write guard: storage writes reload this component (the
      // side panel subscribes to requestStorage), so persisting an
      // unchanged fee loops forever.
      if (
        transaction.request.maxFeePerGas === selectedFeeData.maxFeePerGas &&
        transaction.request.maxPriorityFeePerGas === selectedFeeData.maxPriorityFeePerGas
      ) {
        return;
      }

      // Remove gasPrice from request and requestInfo.params[0]
      delete transaction.request.gasPrice;
      delete transaction.requestInfo.params[0].gasPrice;

      // Set maxFeePerGas and maxPriorityFeePerGas in request and requestInfo.params[0]
      transaction.request.maxFeePerGas = selectedFeeData.maxFeePerGas;
      transaction.request.maxPriorityFeePerGas = selectedFeeData.maxPriorityFeePerGas;

      transaction.requestInfo.params[0].maxFeePerGas = selectedFeeData.maxFeePerGas;
      transaction.requestInfo.params[0].maxPriorityFeePerGas = selectedFeeData.maxPriorityFeePerGas;

      // Remove gasPrice from top-level transaction
      delete transaction.gasPrice;
    } else {
      const gasPriceInWei = gweiToWei(feeInGwei);

      selectedFeeData = {
        gasPrice: decimalToHex(gasPriceInWei),
      };

      if (transaction.request.gasPrice === selectedFeeData.gasPrice) {
        return;
      }

      // Set gasPrice in request and requestInfo.params[0]
      transaction.request.gasPrice = selectedFeeData.gasPrice;
      transaction.requestInfo.params[0].gasPrice = selectedFeeData.gasPrice;

      // Remove maxFeePerGas and maxPriorityFeePerGas from request and requestInfo.params[0]
      delete transaction.request.maxFeePerGas;
      delete transaction.request.maxPriorityFeePerGas;

      delete transaction.requestInfo.params[0].maxFeePerGas;
      delete transaction.requestInfo.params[0].maxPriorityFeePerGas;

      // Set gasPrice in top-level transaction
      transaction.request.gasPrice = selectedFeeData.gasPrice;

      // Remove maxFeePerGas and maxPriorityFeePerGas from top-level transaction
      delete transaction.maxFeePerGas;
      delete transaction.maxPriorityFeePerGas;
    }

    // Mark the fees as wallet-written so the reload doesn't mistake
    // them for dApp-supplied values and flip into dappSuggested mode.
    transaction.feeSetByWallet = true;
    requestStorage.updateEventById(transaction.id, transaction);
  };

  return (
    <Fragment>
      {(loading || !assetContext) && <Spinner size="xl" color="blue.500" />}

      {!loading && (
        <Heading as="h6" size="sm" mt={4}>
          <Text>Current Fee: {displayFee ? `${displayFee} Gwei ($${usdFee} USD)` : 'No fee selected'}</Text>
          <Text>Current Limit: {gasLimit}</Text>
        </Heading>
      )}

      {!loading && !dappProvidedFee && (
        <Text fontSize="sm" fontStyle="italic" mt={2}>
          Please select a fee option below:
        </Text>
      )}

      {feeWarning && (
        <Alert status="warning" borderRadius="md" mb={2}>
          <AlertTitle>Warning</AlertTitle>
          DApp suggested fee is lower than the network recommended fee.
        </Alert>
      )}

      {!loading && feeError && (
        <Box mb={2}>
          <IssueNotice
            issue={{
              icon: 'connection',
              title: 'Fee estimate unavailable',
              description: 'Check the network connection and request a new estimate before approving.',
            }}
          />
          <Button size="sm" mt={2} onClick={getFee}>
            Retry
          </Button>
        </Box>
      )}

      {!loading && assetContext && (
        <FormControl as="fieldset" mt={4}>
          <RadioGroup name="fee" value={selectedFee} onChange={handleFeeChange}>
            {dappProvidedFee && fees.dappSuggested && (
              <Radio value="dappSuggested" colorScheme="blue">
                DApp Suggested Fee ({fees.dappSuggested} Gwei){' '}
                <Badge colorScheme="blue">${calculateUsdValue(fees.dappSuggested)} USD</Badge>
              </Radio>
            )}
            <Radio value="low" colorScheme="green" mt={2}>
              Low ({fees.low} Gwei) <Badge colorScheme="green">${calculateUsdValue(fees.low)} USD</Badge>
            </Radio>
            <Radio value="medium" colorScheme="yellow" mt={2}>
              Medium ({fees.medium} Gwei) <Badge colorScheme="yellow">${calculateUsdValue(fees.medium)} USD</Badge>
            </Radio>
            <Radio value="high" colorScheme="red" mt={2}>
              High ({fees.high} Gwei) <Badge colorScheme="red">${calculateUsdValue(fees.high)} USD</Badge>
            </Radio>
            <br />
            <Radio value="custom" mt={2}>
              Custom Fee
            </Radio>
          </RadioGroup>
          {selectedFee === 'custom' && (
            <InputGroup size="md" mt={2}>
              <InputLeftAddon>Gwei</InputLeftAddon>
              <Input
                variant="outline"
                value={customFee}
                onChange={handleCustomFeeChange}
                margin="normal"
                type="number"
                bg="white"
                color="black"
              />
            </InputGroup>
          )}
        </FormControl>
      )}

      {selectedFee === 'custom' && (
        <Box display="flex" alignItems="center" mt={4} justifyContent="space-between">
          <Button variant="outline" onClick={handleSubmit}>
            Update Fee
          </Button>
        </Box>
      )}

      {/*<Box display="flex" alignItems="center" mt={4} justifyContent="space-between">*/}
      {/*  <Box display="flex" alignItems="center">*/}
      {/*    <Text fontSize="sm" fontStyle="italic" mr={2}>*/}
      {/*      Use EIP-1559:*/}
      {/*    </Text>*/}
      {/*    <Switch*/}
      {/*        id="isEIP1559"*/}
      {/*        isChecked={isEIP1559}*/}
      {/*        isDisabled={transaction.networkId !== 'eip155:1'}*/}
      {/*        onChange={() => setIsEIP1559(!isEIP1559)}*/}
      {/*        colorScheme={isEIP1559 ? 'blue' : 'gray'}*/}
      {/*    />*/}
      {/*  </Box>*/}
      {/*</Box>*/}
    </Fragment>
  );
};

export default RequestFeeCard;
