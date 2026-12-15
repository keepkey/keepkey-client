import { ChainToNetworkId } from './chainConfig';

/** UI hint and capability probe only. Desktop checks the claimed quote, actual
 * instructions, nonce mode and certification before starting device review. */
export function canRequestSolanaSwapReview(params: {
  quoteId?: string;
  fromChainId: string;
  fromCaip: string;
  integration?: string;
  inboundAddress?: string;
  isMax?: boolean;
  relayTx?: { serializedTx?: string };
  allowSolanaBlindSigning?: boolean;
}): boolean {
  if (
    params?.fromChainId !== 'solana' ||
    typeof params.quoteId !== 'string' ||
    !params.quoteId.trim() ||
    typeof params.fromCaip !== 'string' ||
    params.allowSolanaBlindSigning
  )
    return false;
  const prefix = ChainToNetworkId.SOL + '/';
  if (!params.fromCaip.startsWith(prefix)) return false;
  const asset = params.fromCaip.slice(prefix.length);
  if (params.relayTx != null) {
    return (
      typeof params.integration === 'string' &&
      params.integration.toLowerCase() === 'relay' &&
      typeof params.relayTx.serializedTx === 'string' &&
      !!params.relayTx.serializedTx.trim() &&
      (asset === 'slip44:501' || /^token:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(asset))
    );
  }
  return (
    asset === 'slip44:501' &&
    !params.isMax &&
    typeof params.inboundAddress === 'string' &&
    !!params.inboundAddress.trim()
  );
}
