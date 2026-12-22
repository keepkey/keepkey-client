import { base58 } from '@scure/base';
import { formatEther, parseEther } from 'ethers';
import { withRpcFailoverByNetworkId } from './chains/rpcFailover';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isHash = (value: unknown): value is string =>
  typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/i.test(value);

const address = (value: unknown) =>
  typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0+$/i.test(value)
    ? value.toLowerCase()
    : undefined;

// As in Desktop's swap-deposit-routing, NEAR may be listed as the swapper
// behind an aggregator. Never use a partial provider name to select the route.
const isNear = (label: unknown) =>
  typeof label === 'string' && /^(near|nearintents|near1click)$/i.test(label.replace(/[\s_.-]/g, ''));

function depositIntent(row: unknown, txid: string) {
  if (
    !isRecord(row) ||
    !isHash(txid) ||
    row.txid !== txid ||
    (row.status !== 'pending' && row.status !== 'confirming') ||
    !isRecord(row.statusCheck) ||
    !Number.isSafeInteger(row.statusCheck.checkedAt) ||
    Number(row.statusCheck.checkedAt) <= 0 ||
    row.statusCheck.error != null ||
    row.error != null ||
    row.completedAt != null ||
    row.outboundTxid ||
    row.receivedOutput ||
    row.memo ||
    row.router ||
    row.fromCaip !== 'eip155:1/slip44:60' ||
    row.toCaip !== 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501' ||
    row.fromChainId !== 'ethereum' ||
    row.toChainId !== 'solana' ||
    (!isNear(row.swapper) && !isNear(row.integration)) ||
    typeof row.fromAmount !== 'string' ||
    !/^(?:0|[1-9]\d{0,59})(?:\.\d{1,18})?$/.test(row.fromAmount) ||
    !isRecord(row.trackingContext)
  )
    return;

  const { fromAddress, toAddress, fromAmountBaseUnits, nearIntents } = row.trackingContext;
  const sender = address(fromAddress);
  const deposit = address(row.inboundAddress);
  if (!sender || !deposit || sender === deposit || !isRecord(nearIntents)) return;
  if (typeof toAddress !== 'string' || toAddress.length > 44 || base58.decode(toAddress).length !== 32) return;
  if (
    (nearIntents.depositAddress != null && address(nearIntents.depositAddress) !== deposit) ||
    (nearIntents.refundTo != null && address(nearIntents.refundTo) !== sender) ||
    (nearIntents.recipient != null && nearIntents.recipient !== toAddress) ||
    (nearIntents.originAsset != null && nearIntents.originAsset !== 'nep141:eth.omft.near') ||
    (nearIntents.destinationAsset != null && nearIntents.destinationAsset !== 'nep141:sol.omft.near') ||
    (nearIntents.sourceDecimals != null && nearIntents.sourceDecimals !== 18) ||
    (nearIntents.destinationDecimals != null && nearIntents.destinationDecimals !== 9)
  )
    return;

  // Desktop 1.7.8 can reduce the native transfer to reserve gas while both
  // saved amounts still describe the original order. Check they agree.
  const quoted = parseEther(row.fromAmount);
  if (
    quoted <= 0n ||
    typeof fromAmountBaseUnits !== 'string' ||
    !/^(?:\d{1,78}|0x[0-9a-fA-F]{1,64})$/.test(fromAmountBaseUnits) ||
    BigInt(fromAmountBaseUnits) !== quoted
  )
    return;
  return { sender, deposit, quoted };
}

/** Manual History rescan only. This verifies one deposit, never the remaining
 * amount owed, destination payout or refund. Only the public hash leaves the worker. */
export async function checkSwapDeposit(record: unknown, txid: string): Promise<string | undefined> {
  try {
    const intent = depositIntent(record, txid);
    if (!intent) return;
    return await withRpcFailoverByNetworkId('eip155:1', async provider => {
      // The provider has a static network hint. Verify the endpoint itself.
      if ((await provider.send('eth_chainId', [])) !== '0x1') return;
      const [tx, receipt] = await Promise.all([
        provider.send('eth_getTransactionByHash', [txid]),
        provider.send('eth_getTransactionReceipt', [txid]),
      ]);
      if (
        !isRecord(tx) ||
        !isRecord(receipt) ||
        tx.chainId !== '0x1' ||
        tx.hash !== txid ||
        receipt.transactionHash !== txid ||
        receipt.status !== '0x1' ||
        !isHash(tx.blockHash) ||
        tx.blockHash !== receipt.blockHash ||
        typeof tx.blockNumber !== 'string' ||
        !/^0x[1-9a-f][0-9a-f]{0,63}$/i.test(tx.blockNumber) ||
        tx.blockNumber !== receipt.blockNumber ||
        address(tx.from) !== intent.sender ||
        address(receipt.from) !== intent.sender ||
        address(tx.to) !== intent.deposit ||
        address(receipt.to) !== intent.deposit ||
        tx.input !== '0x' ||
        typeof tx.value !== 'string' ||
        !/^0x[1-9a-f][0-9a-f]{0,63}$/i.test(tx.value)
      )
        return;
      const deposited = BigInt(tx.value);
      return deposited < intent.quoted ? formatEther(deposited).replace(/\.0$/, '') : undefined;
    });
  } catch {
    // Failure to verify leaves Desktop's tracking state untouched.
    return;
  }
}

const max = (...values: bigint[]) => values.reduce((a, b) => (a > b ? a : b));

/** Desktop 1.7.x sends the quoted value unless value + gas exceeds the balance.
 * Its gas is at most 150k units (or the quoted limit) at the quoted fee, or a
 * live fee no lower than 3 gwei. Double that, because Desktop reads the fee
 * again after our check and may use a larger base-fee multiplier than ethers. */
export function ethDepositReserve(liveFee: bigint | null, relay?: { gasLimit?: unknown; maxFeePerGas?: unknown }) {
  const quoted = (value: unknown) => (value ? BigInt(String(value)) : 0n);
  return 2n * max(150_000n, quoted(relay?.gasLimit)) * max(3_000_000_000n, liveFee ?? 0n, quoted(relay?.maxFeePerGas));
}

/** Run immediately before asking Desktop to execute. Desktop cannot shrink a
 * mainnet deposit when this passes, short of the balance falling or the fee more
 * than doubling before it builds the transaction. */
export async function checkDepositFunding(
  sender: string,
  relay: { value: string; gasLimit?: unknown; maxFeePerGas?: unknown },
): Promise<'ok' | 'insufficient' | 'pending' | 'unavailable'> {
  try {
    return await withRpcFailoverByNetworkId('eip155:1', async provider => {
      try {
        if ((await provider.send('eth_chainId', [])) !== '0x1') throw Error('wrong chain');
        const [balance, latest, pending, fees] = await Promise.all([
          provider.getBalance(sender),
          provider.getTransactionCount(sender, 'latest'),
          provider.getTransactionCount(sender, 'pending'),
          provider.getFeeData(),
        ]);
        // A pending transaction can lower the balance before Desktop reads it.
        if (pending > latest) return 'pending';
        const fee = fees.maxFeePerGas ?? fees.gasPrice;
        if (!fee) throw Error('no fee data');
        return balance >= BigInt(relay.value) + ethDepositReserve(fee, relay) ? 'ok' : 'insufficient';
      } catch (error) {
        // One bad server proves nothing about a balance. "network" marks the
        // failure as transient, so the failover tries every remaining server.
        throw Error('network: ' + (error instanceof Error ? error.message : error));
      }
    });
  } catch (error) {
    console.warn('[swapDepositCheck] ETH balance check failed on every server:', error);
    return 'unavailable';
  }
}
