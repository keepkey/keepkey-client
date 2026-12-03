import { getAddress, isHexString, toQuantity, Transaction } from 'ethers';
import { createProviderRpcError } from '../utils';

const invalid = (message: string) => createProviderRpcError(-32602, message);

function quantity(value: unknown, field: string): string {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^(0x[0-9a-f]+|[0-9]+)$/i.test(value))) {
    throw invalid(`Invalid ${field}`);
  }
  return toQuantity(value);
}

function calldata(value: unknown): string {
  if (!isHexString(value, true)) throw invalid('Invalid transaction calldata');
  return value.toLowerCase();
}

/** Resolve every dApp alias once, before any sender-dependent RPC. */
export function normalizeEvmRequest(tx: any, account: string, chainId: unknown) {
  if (!account || !tx || typeof tx !== 'object') throw invalid('Missing active account or transaction');
  const from = getAddress(account);
  if (tx.from !== undefined && (typeof tx.from !== 'string' || tx.from.toLowerCase() !== from.toLowerCase())) {
    throw invalid('Transaction sender does not match the active account');
  }
  const data =
    tx.data === undefined && tx.input === undefined ? '0x' : calldata(tx.data === undefined ? tx.input : tx.data);
  if (tx.input !== undefined && calldata(tx.input) !== data) throw invalid('Conflicting input and data');
  const normalizedChain = Number(quantity(chainId, 'chainId'));
  if (!Number.isSafeInteger(normalizedChain) || normalizedChain < 1 || normalizedChain > 0xffffffff) {
    throw invalid('Unsupported chainId');
  }
  const gas = tx.gas === undefined ? tx.gasLimit : tx.gas;
  if (tx.gasLimit !== undefined && quantity(tx.gasLimit, 'gasLimit') !== quantity(gas, 'gas')) {
    throw invalid('Conflicting gas and gasLimit');
  }
  const gasPrice = tx.gasPrice === undefined ? undefined : quantity(tx.gasPrice, 'gasPrice');
  const maxFeePerGas = tx.maxFeePerGas === undefined ? undefined : quantity(tx.maxFeePerGas, 'maxFeePerGas');
  const maxPriorityFeePerGas =
    tx.maxPriorityFeePerGas === undefined ? undefined : quantity(tx.maxPriorityFeePerGas, 'maxPriorityFeePerGas');
  if ((maxFeePerGas || maxPriorityFeePerGas) && gasPrice) throw invalid('Conflicting fee models');
  if (maxPriorityFeePerGas && !maxFeePerGas) throw invalid('Missing maxFeePerGas');
  if (
    (tx.accessList !== undefined && (!Array.isArray(tx.accessList) || tx.accessList.length)) ||
    tx.authorizationList !== undefined ||
    tx.blobVersionedHashes !== undefined ||
    tx.maxFeePerBlobGas !== undefined
  ) {
    throw invalid('Unsupported transaction fields');
  }
  return {
    from,
    to: getAddress(tx.to),
    chainId: normalizedChain,
    data,
    value: quantity(tx.value === undefined ? 0 : tx.value, 'value'),
    ...(tx.type !== undefined && { type: quantity(tx.type, 'type') }),
    ...(tx.nonce !== undefined && { nonce: quantity(tx.nonce, 'nonce') }),
    ...(gas !== undefined && { gasLimit: quantity(gas, 'gas') }),
    ...(gasPrice && { gasPrice }),
    ...(maxFeePerGas && { maxFeePerGas, maxPriorityFeePerGas: maxPriorityFeePerGas ?? '0x0' }),
  };
}

/** Project the finalized card into the same fields for ClearSign and for Vault. */
export function evmSigningFields(tx: ReturnType<typeof normalizeEvmRequest>) {
  const { from, to, chainId, data, value, nonce, gasLimit, gasPrice, maxFeePerGas, maxPriorityFeePerGas } = tx;
  if (!nonce || !gasLimit || (!gasPrice && !(maxFeePerGas && maxPriorityFeePerGas))) {
    throw invalid('Incomplete EVM transaction');
  }
  if (tx.type !== undefined && tx.type !== (gasPrice ? '0x0' : '0x2'))
    throw invalid('Unsupported transaction type for these fees');
  return {
    from,
    to,
    chainId,
    data,
    value,
    nonce,
    gas: gasLimit,
    ...(gasPrice ? { gasPrice } : { maxFeePerGas, maxPriorityFeePerGas }),
  };
}

export function verifySignedEvmTransaction(fields: ReturnType<typeof evmSigningFields>, serialized: string) {
  const { from, gas, ...rest } = fields;
  const expected = Transaction.from({
    ...rest,
    nonce: Number(fields.nonce),
    gasLimit: gas,
    type: 'gasPrice' in fields ? 0 : 2,
  });
  const signed = Transaction.from(serialized);
  if (!signed.from || signed.from !== from || signed.unsignedHash !== expected.unsignedHash) {
    throw invalid('Signed transaction differs from the approved fields');
  }
}
