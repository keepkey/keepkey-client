import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Button, Flex, Heading, IconButton, Text, useClipboard } from '@chakra-ui/react';
import {
  FiAlertTriangle,
  FiCheck,
  FiClock,
  FiCopy,
  FiEdit3,
  FiGlobe,
  FiHelpCircle,
  FiLock,
  FiShield,
  FiSlash,
  FiWifiOff,
  FiX,
} from 'react-icons/fi';
import { SiBitcoin, SiSolana } from 'react-icons/si';
import { BTC_NETWORK_ID, getNetworkName, SOLANA_NETWORK_ID } from '../components/header/headerConstants';
import { networkLogo } from '../styles/networkLogos';
import { fonts, tokens as T } from '../styles/tokens';
import { describeIssue, requestHost, requestLabel } from './issueDescription';
import type { Issue, IssueContext } from './issueDescription';

const icons = {
  declined: FiSlash,
  locked: FiLock,
  connection: FiWifiOff,
  clock: FiClock,
  blocked: FiShield,
  uncertain: FiHelpCircle,
  failed: FiAlertTriangle,
};

function tone(issue: Issue) {
  return issue.icon === 'failed' ? '#FF9795' : issue.icon === 'declined' ? '#CDC8C0' : T.accentHi;
}

function Network({ networkId }: { networkId?: string }) {
  const gradient = useId().replace(/:/g, '');
  const id = typeof networkId === 'string' ? networkId.split('/')[0] : '';
  const label = getNetworkName(id);
  if (typeof label !== 'string' || !label) return null;
  const mark = networkLogo(id);
  return (
    <Flex
      align="center"
      gap="6px"
      bg={T.bg2}
      border={'1px solid ' + T.lineHi}
      borderRadius="full"
      px="10px"
      py="4px"
      fontSize="12px"
      fontWeight={600}>
      {id === SOLANA_NETWORK_ID ? (
        <>
          <svg width="0" height="0" aria-hidden style={{ position: 'absolute' }}>
            <defs>
              <linearGradient id={gradient} x1="0" y1="1" x2="0.8" y2="0">
                <stop stopColor="#9945FF" />
                <stop offset="1" stopColor="#14F195" />
              </linearGradient>
            </defs>
          </svg>
          <SiSolana aria-hidden size={14} fill={'url(#' + gradient + ')'} />
        </>
      ) : id === BTC_NETWORK_ID ? (
        <SiBitcoin aria-hidden size={14} color="#F7931A" />
      ) : mark ? (
        <img alt="" width={15} height={15} src={mark} />
      ) : (
        <FiGlobe aria-hidden size={14} />
      )}
      {label}
    </Flex>
  );
}

type Props = {
  error: unknown;
  kind?: string | null;
  context?: IssueContext;
  code?: number;
  onClose?: () => void;
};

function IssueText({ issue, compact = false }: { issue: Issue; compact?: boolean }) {
  return (
    <Box minW={0} role={issue.icon === 'declined' ? 'status' : 'alert'} aria-atomic="true">
      <Heading
        as="h2"
        color={T.text}
        fontFamily={fonts.ui}
        fontSize={compact ? '15px' : '23px'}
        letterSpacing="-0.025em"
        lineHeight="1.2">
        {issue.title}
      </Heading>
      <Text mt={compact ? '4px' : '9px'} color={T.dim} lineHeight="1.5" fontSize={compact ? '13px' : '14px'}>
        {issue.description}
      </Text>
    </Box>
  );
}

/** Short form used in swap screens and send notifications. */
export function RequestNotice({ error, kind, context, code, onClose }: Props) {
  return <IssueNotice issue={describeIssue(error, kind, context, code)} onClose={onClose} />;
}

// Only pass copy written in the extension here. Provider and website errors
// go through RequestNotice so their contents never become display text.
export function IssueNotice({ issue, onClose }: { issue: Issue; onClose?: () => void }) {
  const Icon = icons[issue.icon];
  const color = tone(issue);
  return (
    <Flex
      align="start"
      color={T.text}
      bg={T.surfaceHi}
      border={'1px solid ' + T.line3}
      p="14px"
      gap="10px"
      borderRadius="14px"
      maxW="100%"
      fontFamily={fonts.ui}>
      <Flex
        align="center"
        justify="center"
        flexShrink={0}
        color={color}
        borderRadius="full"
        boxSize="32px"
        bg={color + '14'}>
        <Icon size={17} aria-hidden />
      </Flex>
      <IssueText compact issue={issue} />
      {onClose && (
        <IconButton
          type="button"
          aria-label="Dismiss notice"
          variant="ghost"
          size="sm"
          color={T.dim}
          icon={<FiX />}
          onClick={onClose}
        />
      )}
    </Flex>
  );
}

function Detail({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  return (
    <Flex
      align="center"
      justify="space-between"
      gap="10px"
      flexWrap="wrap"
      fontSize="13px"
      py="10px"
      _notFirst={{ borderTop: '1px solid ' + T.lineHi }}>
      <Flex as="dt" gap="7px" align="center" color={T.dim}>
        {icon} {label}
      </Flex>
      <Box as="dd" marginLeft="auto" minW={0} textAlign="right" overflowWrap="anywhere" fontWeight={600}>
        {children}
      </Box>
    </Flex>
  );
}

function TransactionId({ id }: { id: string }) {
  const { onCopy, hasCopied } = useClipboard(id);
  return (
    <Flex align="center" gap="4px">
      <Text fontFamily={fonts.mono} fontSize="12px" title={id}>
        {id.slice(0, 7)}…{id.slice(-6)}
      </Text>
      <IconButton
        variant="ghost"
        color={hasCopied ? T.good : T.accentHi}
        aria-label={hasCopied ? 'Transaction ID copied' : 'Copy transaction ID'}
        size="xs"
        icon={hasCopied ? <FiCheck /> : <FiCopy />}
        onClick={onCopy}
      />
    </Flex>
  );
}

export function RequestIssue({
  error,
  kind,
  context,
  code,
  networkId,
  siteUrl,
  method,
  txid,
  onClose,
}: Props & {
  networkId?: string;
  siteUrl?: string;
  method?: string;
  txid?: string;
  onClose: () => void;
}) {
  const issue = describeIssue(error, kind, context, code);
  const [closing, setClosing] = useState(false);
  const [closeFailed, setCloseFailed] = useState(false);
  const close = async () => {
    if (closing) return;
    setClosing(true);
    setCloseFailed(false);
    try {
      await onClose();
    } catch {
      setCloseFailed(true);
    } finally {
      setClosing(false);
    }
  };
  const host = requestHost(siteUrl);
  const Icon = icons[issue.icon];
  const color = tone(issue);
  const showId =
    typeof txid === 'string' && /^(?:0x[0-9a-f]{64}|[0-9a-f]{64}|[1-9A-HJ-NP-Za-km-z]{64,88})$/i.test(txid);
  return (
    <Flex
      direction="column"
      align="center"
      w="full"
      my="auto"
      fontFamily={fonts.ui}
      color={T.text}
      data-request-issue={issue.icon}>
      <Box
        w="full"
        maxW="380px"
        bg={T.surface}
        border={'1px solid ' + T.lineHi}
        borderRadius="20px"
        p="clamp(14px, 5vw, 22px)"
        boxShadow="0 14px 40px #0003">
        <Flex as="header" align="center" justify="space-between" flexWrap="wrap" gap="6px">
          <Flex align="center" gap="8px" fontWeight={650} letterSpacing="-0.03em" fontSize="16px">
            <img src="/icon-128.png" width={22} height={22} alt="" />
            KeepKey
          </Flex>
          <Network networkId={networkId} />
        </Flex>
        <Box textAlign="center" my="24px">
          <Flex
            aria-hidden
            align="center"
            justify="center"
            borderRadius="full"
            boxSize="68px"
            mx="auto"
            mb="19px"
            color={color}
            border={'1px solid ' + color + '40'}
            bg={'linear-gradient(160deg, ' + color + '20, ' + color + '08)'}
            boxShadow={'0 0 0 7px ' + color + '07, 0 0 42px ' + color + '10'}>
            <Icon size={30} strokeWidth={1.7} />
          </Flex>
          <IssueText issue={issue} />
        </Box>
        {context !== 'panel' && (
          <Box as="dl" bg={T.bg2} borderRadius="12px" px="14px" py="2px" mb="20px" border={'1px solid ' + T.line}>
            {host && (
              <Detail label="Site" icon={<FiGlobe aria-hidden size={15} />}>
                <bdi>{host}</bdi>
              </Detail>
            )}
            <Detail label="Request" icon={<FiEdit3 aria-hidden size={15} />}>
              {requestLabel(method)}
            </Detail>
            {issue.reason && (
              <Detail label="Reason" icon={<FiAlertTriangle aria-hidden size={15} />}>
                {issue.reason}
              </Detail>
            )}
            {showId && (
              <Detail label="Transaction ID" icon={null}>
                <TransactionId id={txid} />
              </Detail>
            )}
          </Box>
        )}
        {closeFailed && (
          <Text role="alert" fontSize="13px" color={T.accentHi} mb="3">
            Couldn’t update request history. Copy any transaction ID and try closing again.
          </Text>
        )}
        <Button
          type="button"
          variant="solid"
          isLoading={closing}
          width="full"
          mb="6px"
          minHeight="44px"
          onClick={close}>
          {context === 'panel' ? 'Reload panel' : 'Close'}
        </Button>
      </Box>
    </Flex>
  );
}

export function RequestDataIssue() {
  return (
    <IssueNotice
      issue={{
        icon: 'blocked',
        title: 'Request details unavailable',
        description: 'Reopen the request to check its details. Reject it if you can’t verify what will change.',
      }}
    />
  );
}
