import { balanceIssue } from '../approval/panelToast';
import { IssueNotice } from '../approval/RequestIssue';
import React from 'react';
import { Flex, Box, Button, Text } from '@chakra-ui/react';
import { FiSliders } from 'react-icons/fi';
import { AssetIcon } from './AssetIcon';
import { HairlineRow, SkeletonRows } from './v2/primitives';
import { getChainDisplayName } from './chainDisplay';
import { badgeNetworkFor, formatQuantity, formatUsdAmount } from '@extension/shared';
import AssetSelect from './AssetSelect';
import type { ChainAsset } from './portfolio';
import type { usePortfolio } from './usePortfolio';

interface BalancesProps {
  wallet: ReturnType<typeof usePortfolio>;
  onSelectAsset: (asset: ChainAsset) => void;
  onPreview?: (networkId?: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
  showAddBlockchain: boolean;
  setShowAddBlockchain: (show: boolean) => void;
}

const Balances = ({
  wallet,
  onSelectAsset,
  onPreview,
  onRefresh,
  refreshing,
  showAddBlockchain,
  setShowAddBlockchain,
}: BalancesProps) => {
  const { portfolio, loading, balanceError, catalogError, hidden, saveHidden, loadCatalog } = wallet;
  if (showAddBlockchain) {
    return (
      <AssetSelect
        setShowAssetSelect={setShowAddBlockchain}
        chains={portfolio.chains}
        hidden={hidden}
        saveHidden={saveHidden}
        loadCatalog={loadCatalog}
        catalogError={catalogError}
      />
    );
  }

  if (!portfolio.chains.length && !catalogError) {
    return <SkeletonRows count={5} />;
  }

  return (
    <Flex flex="1" minHeight={0} width="100%" direction="column">
      <Flex justify="space-between" align="center" minH="36px">
        <Text className="kk-eyebrow">Assets</Text>
        <Button
          variant="link"
          size="xs"
          color="kk.dim"
          minH="32px"
          leftIcon={<FiSliders />}
          onClick={() => setShowAddBlockchain(true)}>
          Manage chains
        </Button>
      </Flex>
      <Box overflowY="auto" flex="1" role="region" aria-label="Wallet assets">
        {(balanceError || catalogError) && (
          <Box mb={2}>
            {balanceError && <IssueNotice issue={balanceIssue(balanceError)} />}
            {catalogError && (
              <Text role="alert" color="kk.warn" fontSize="sm">
                Couldn’t load the chain list.
              </Text>
            )}
            <Button mt={2} variant="outline" size="sm" onClick={onRefresh} isLoading={refreshing}>
              Retry
            </Button>
          </Box>
        )}
        {!portfolio.visible.length && !catalogError && (
          <Text color="kk.dim" py={6} fontSize="sm" textAlign="center">
            Use Manage chains to choose which assets appear here.
          </Text>
        )}
        {portfolio.visible.map(({ asset, quantity, value, status, tokenCount, required }, index) => {
          const chainName = getChainDisplayName(asset.networkId);
          const badgeNetworkId = badgeNetworkFor({ networkId: asset.networkId, caip: asset.caip, isNative: true });
          const assetFirst = asset.symbol === 'ETH';
          const qty = `${quantity === null ? '—' : formatQuantity(quantity)} ${asset.symbol}`;
          const tokens = tokenCount > 0 ? `+${tokenCount} ${tokenCount === 1 ? 'token' : 'tokens'}` : null;
          const parts = assetFirst
            ? [chainName === asset.networkId ? asset.name : chainName, qty, tokens]
            : [qty, tokens];
          return (
            <HairlineRow
              key={asset.networkId}
              icon={<AssetIcon src={asset.icon} symbol={asset.symbol} size={28} badgeNetworkId={badgeNetworkId} />}
              title={assetFirst ? asset.symbol : chainName !== asset.networkId ? chainName : asset.name}
              subtitle={status || parts.filter(Boolean).join(' · ')}
              value={loading ? '…' : value === null ? '—' : `$${formatUsdAmount(value)}`}
              delta={required ? `View only · FW ${required}+` : undefined}
              deltaColor="kk.warn"
              delayMs={Math.min(index, 5) * 40}
              onPreview={onPreview && (active => onPreview(active ? asset.networkId : undefined))}
              onClick={required ? undefined : () => onSelectAsset(asset)}
            />
          );
        })}
      </Box>
    </Flex>
  );
};

export default Balances;
