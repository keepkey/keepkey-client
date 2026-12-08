import { createProviderRpcError } from './utils';

// The Send form's handlers build a native-coin transfer and ignore a token CAIP, so "99 USDC" would be
// signed as 99 SOL. Only Tron (TRC-20) and Hive (HBD by denom) read the asset.
export const assertSendableAsset = (chain: string, caip: unknown) => {
  if (chain === 'tron' || chain === 'hive') return;
  if (chain === 'ethereum') return; // ERC-20 transfer; providerGuard refuses other asset kinds
  if (chain === 'thorchain' && typeof caip === 'string' && caip.includes('/denom:')) return; // built by Desktop
  if (chain === 'solana' && typeof caip === 'string' && caip.includes('/token:')) return; // built by Desktop
  if (typeof caip === 'string' && caip && !caip.includes('/slip44:')) {
    throw createProviderRpcError(4200, 'Sending tokens from the extension is not supported yet. Nothing was signed.');
  }
};
