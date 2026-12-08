import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { formatUnits } from 'ethers';
import { createProviderRpcError } from '../utils';

const base58 = createBase58check(sha256);
const invalid = (message: string) => createProviderRpcError(-32602, message);

// The supported subset of protocol.Transaction.raw, Contract and google.protobuf.Any.
// Reject unknown fields, repeated singular fields and multiple contracts at every depth.
function fields(bytes: Uint8Array, schema: Record<number, string>) {
  let pos = 0;
  const varint = (): bigint => {
    let result = 0n;
    for (let shift = 0n; shift < 64n && pos < bytes.length; shift += 7n) {
      const byte = bytes[pos++];
      if (shift === 63n && byte > 1) break;
      result |= BigInt(byte & 127) << shift;
      if (byte < 128) {
        if (shift && byte === 0) throw invalid('Noncanonical Tron protobuf integer');
        return result;
      }
    }
    throw invalid('Malformed Tron protobuf integer');
  };
  const result: Record<string, Uint8Array | bigint> = {};
  while (pos < bytes.length) {
    const tag = Number(varint());
    const key = schema[tag];
    if (!key || key in result) throw invalid('Unsupported or duplicate Tron protobuf field');
    const value = varint();
    if (tag % 8 === 0) {
      if (value > 0x7fffffffffffffffn) throw invalid('Negative Tron transaction field');
      result[key] = value;
    } else {
      if (value > BigInt(bytes.length - pos)) throw invalid('Truncated Tron protobuf field');
      const end = pos + Number(value);
      result[key] = bytes.subarray(pos, end);
      pos = end;
    }
  }
  return result;
}

function bytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw invalid('Missing Tron protobuf field');
  return value;
}

function address(value: unknown): string {
  const payload = bytes(value);
  if (payload.length !== 21 || payload[0] !== 0x41) throw invalid('Invalid Tron address');
  return base58.encode(payload);
}

type Mirror = string | bigint | Uint8Array | Mirror[] | { [key: string]: Mirror };

/** Compare all signed fields, including header, permission, memo and fees. TronWeb
 * may render addresses in base58 or hex and exact int64 values as decimal strings. */
function matchesMirror(expected: Mirror, actual: any, key = ''): boolean {
  if (typeof expected === 'bigint') {
    if (actual === undefined) return expected === 0n;
    return (Number.isSafeInteger(actual) || typeof actual === 'string') && String(actual) === expected.toString();
  }
  if (expected instanceof Uint8Array) {
    if (typeof actual !== 'string') return false;
    return actual.toLowerCase() === bytesToHex(expected) || (key.endsWith('_address') && actual === address(expected));
  }
  if (typeof expected === 'string') return expected === actual;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) => matchesMirror(item, actual[index]))
    );
  }
  return (
    actual !== null &&
    typeof actual === 'object' &&
    !Array.isArray(actual) &&
    Object.keys(expected).every(k => matchesMirror(expected[k], actual[k], k)) &&
    Object.keys(actual).every(k => Object.hasOwn(expected, k))
  );
}

export function decodeTronTransaction(tx: { raw_data_hex: string; raw_data?: unknown; txID?: string }) {
  if (typeof tx.raw_data_hex !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(tx.raw_data_hex))
    throw invalid('Invalid raw_data_hex');
  const raw = hexToBytes(tx.raw_data_hex);
  const txID = bytesToHex(sha256(raw));
  if (tx.txID !== undefined && (typeof tx.txID !== 'string' || tx.txID.toLowerCase() !== txID))
    throw invalid('Tron transaction ID mismatch');
  const top = fields(raw, {
    10: 'ref_block_bytes',
    24: 'ref_block_num',
    34: 'ref_block_hash',
    64: 'expiration',
    82: 'data',
    90: 'contract',
    112: 'timestamp',
    144: 'fee_limit',
  });
  const contract = fields(bytes(top.contract), { 8: 'type', 18: 'parameter', 40: 'Permission_id' });
  const type = contract.type === 1n ? 'TransferContract' : contract.type === 31n ? 'TriggerSmartContract' : undefined;
  if (!type) throw invalid('Unsupported Tron contract type');
  const parameter = fields(bytes(contract.parameter), { 10: 'type_url', 18: 'value' });
  const type_url = `type.googleapis.com/protocol.${type}`;
  if (bytesToHex(bytes(parameter.type_url)) !== bytesToHex(new TextEncoder().encode(type_url)))
    throw invalid('Tron contract type URL mismatch');
  const native = type === 'TransferContract';
  const value = fields(
    bytes(parameter.value),
    native
      ? { 10: 'owner_address', 18: 'to_address', 24: 'amount' }
      : {
          10: 'owner_address',
          18: 'contract_address',
          24: 'call_value',
          34: 'data',
          40: 'call_token_value',
          48: 'token_id',
        },
  );
  if (
    tx.raw_data !== undefined &&
    !matchesMirror(
      {
        ref_block_num: 0n,
        fee_limit: 0n,
        ...top,
        contract: [
          {
            Permission_id: 0n,
            ...contract,
            type,
            parameter: {
              type_url,
              value: native ? value : { call_value: 0n, call_token_value: 0n, token_id: 0n, ...value },
            },
          },
        ],
      },
      tx.raw_data,
    )
  )
    throw invalid('Tron raw_data does not match raw_data_hex');

  if (typeof contract.Permission_id === 'bigint' && contract.Permission_id > 0x7fffffffn)
    throw invalid('Invalid Tron permission ID');
  const ownerAddress = address(value.owner_address);
  const rawDataHex = tx.raw_data_hex;
  if (native) {
    if (typeof value.amount !== 'bigint' || value.amount <= 0n) throw invalid('Invalid TRX transfer amount');
    return {
      kind: 'trx-transfer' as const,
      ownerAddress,
      toAddress: address(value.to_address),
      amountRaw: value.amount.toString(),
      displayAmount: formatUnits(value.amount, 6),
      rawDataHex,
      txID,
    };
  }
  if (value.call_token_value || value.token_id) throw invalid('Unsupported TRC-10 contract value');
  const contractAddress = address(value.contract_address);
  const data = bytesToHex(bytes(value.data ?? new Uint8Array()));
  const functionSelector = data.slice(0, 8);
  const callValue = value.call_value ?? 0n;
  if (typeof callValue !== 'bigint') throw invalid('Invalid Tron call value');
  if (functionSelector === 'a9059cbb') {
    if (callValue || !/^a9059cbb0{22}(00|41)[a-f0-9]{104}$/.test(data))
      throw invalid('Unsupported TRC-20 transfer encoding or attached TRX');
    const amountRaw = BigInt('0x' + data.slice(72)).toString();
    return {
      kind: 'trc20-transfer' as const,
      ownerAddress,
      contractAddress,
      toAddress: address(hexToBytes('41' + data.slice(32, 72))),
      amountRaw,
      displayAmount: amountRaw,
      rawDataHex,
      txID,
    };
  }
  return {
    kind: 'contract-call' as const,
    ownerAddress,
    contractAddress,
    functionSelector,
    toAddress: contractAddress,
    amountRaw: callValue.toString(),
    displayAmount: formatUnits(callValue, 6),
    rawDataHex,
    txID,
  };
}
