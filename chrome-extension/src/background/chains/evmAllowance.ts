import { formatUnits, getAddress, MaxUint256, toBeHex } from 'ethers';
import { allowanceUnits, type AllowanceChoice, type AllowanceReview } from '@extension/shared';
import type { ClearSignReport } from '../clearSignReport';
import { getCachedFirmwareVersion } from '../firmware';
import { createProviderRpcError } from '../utils';
import type { evmSigningFields } from './evmApproval';
import type { TokenMeta } from './evmTypedData';

type Fields = ReturnType<typeof evmSigningFields>;

// Mainnet USDT in KeepKey's chain-specific uniswap_tokens.def (v7.14.2).
// Never identify this asset from the symbol or a site-supplied decimal count.
const isMainnetUsdt = (fields: Fields) =>
  fields.chainId === 1 && fields.to.toLowerCase() === '0xdac17f958d2ee523a2206206994597c13d831ec7';

function incompatibleFirmware(fields: Fields) {
  if (!isMainnetUsdt(fields)) return;
  const fw = getCachedFirmwareVersion();
  return fw?.major === 7 && fw.minor === 14 && fw.patch === 2 ? '7.14.2' : undefined;
}

/** Only a direct ERC-20 approval observed by Vault. The selector alone is also used for NFTs. */
function matchesApproval(fields: Fields, report: ClearSignReport | undefined, units: string) {
  const changes = report?.simulation?.authorityChanges;
  if (
    !report?.transactionFingerprint ||
    report.chain !== 'Ethereum' ||
    report.protectionLevel === 'P0' ||
    report.simulation?.status !== 'success' ||
    !Array.isArray(changes) ||
    changes.length !== 1 ||
    fields.value !== '0x0' ||
    !/^0x095ea7b30{24}[a-f0-9]{104}$/.test(fields.data) ||
    BigInt('0x' + fields.data.slice(74)).toString() !== units
  )
    return false;
  const change = changes[0];
  const spender = '0x' + fields.data.slice(34, 74);
  return (
    change?.kind === 'allowance' &&
    change.confidence === 'observed' &&
    change.unlimited === (units === MaxUint256.toString()) &&
    change.value === units &&
    !change.revoked &&
    change.assetOrAccount?.toLowerCase() === fields.to.toLowerCase() &&
    change.authority?.toLowerCase() === spender &&
    !/^0x0{40}$/.test(spender)
  );
}

export async function unlimitedApproval(
  fields: Fields,
  report: ClearSignReport | undefined,
  metadata: (token: string) => Promise<TokenMeta | null>,
): Promise<AllowanceReview | undefined> {
  if (!matchesApproval(fields, report, MaxUint256.toString())) return;
  const token = fields.to;
  // Decimals are needed for editing only. An RPC outage must never turn
  // an unlimited request into an ordinary fee-only approval.
  const meta = await metadata(token).catch(() => null);
  const usdt = isMainnetUsdt(fields);
  const decimals = usdt ? (meta && meta.decimals !== 6 ? null : 6) : (meta?.decimals ?? null);
  const incompatible = incompatibleFirmware(fields);
  return {
    token,
    spender: getAddress('0x' + fields.data.slice(34, 74)),
    symbol: usdt ? 'USDT' : (meta?.symbol ?? null),
    decimals,
    ...(incompatible && { incompatibleFirmware: incompatible }),
    stage: 'choose',
    baseUnits: MaxUint256.toString(),
    amount: 'Unlimited',
  };
}

/** Accept just a human-entered value. Contract, chain, spender and calldata prefix stay bound to the original request. */
export function chooseAllowance(fields: Fields, review: AllowanceReview, choice?: AllowanceChoice) {
  if (choice?.source === 'original') {
    assertOriginalSupported(fields, review);
    return { data: fields.data, review: { ...review, stage: 'review' as const } };
  }
  const units = choice?.source === 'limit' && allowanceUnits(choice.amount, review.decimals);
  if (!units || review.decimals === null)
    throw createProviderRpcError(4000, 'Choose a valid spending limit or explicitly keep the original approval.');
  const data = fields.data.slice(0, 74) + toBeHex(BigInt(units), 32).slice(2);
  const amount = formatUnits(BigInt(units), review.decimals).replace(/\.0$/, '');
  return { data, review: { ...review, stage: 'review' as const, baseUnits: units, amount } };
}

// Recheck after a fee review in case device metadata arrived while it was open.
export function assertOriginalSupported(fields: Fields, review?: AllowanceReview) {
  // The firmware refusal also applies if a report could not be retrieved.
  // This guard never enables editing when a simulation is missing.
  if (
    fields.value === '0x0' &&
    /^0x095ea7b30{24}[a-f0-9]{40}f{64}$/.test(fields.data) &&
    (review?.incompatibleFirmware || incompatibleFirmware(fields))
  )
    throw createProviderRpcError(4000, 'KeepKey could not display the unlimited allowance on firmware 7.14.2.');
}

export function verifyRevisedAllowance(
  fields: Fields,
  report: ClearSignReport,
  previousFingerprint: string | undefined,
  review: AllowanceReview,
) {
  if (report.transactionFingerprint === previousFingerprint || !matchesApproval(fields, report, review.baseUnits))
    throw createProviderRpcError(4000, 'Vault could not confirm the updated spending limit. No approval was signed.');
}
