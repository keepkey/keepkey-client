export type IssueContext = 'approval' | 'send' | 'swap' | 'quote' | 'status' | 'load' | 'panel';
type IssueIcon = 'declined' | 'clock' | 'locked' | 'connection' | 'uncertain' | 'blocked' | 'failed';

export type Issue = {
  icon: IssueIcon;
  title: string;
  description: string;
  reason?: string;
};

// Classify old stored events as well as structured errors. Provider text may
// contain secrets, payloads, URLs or instructions. Never show it verbatim.
function errorText(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 2048);
  if (!value || typeof value !== 'object') return '';
  const { message, error } = value as { message?: unknown; error?: unknown };
  const text = typeof message === 'string' ? message : error;
  return typeof text === 'string' ? text.slice(0, 2048) : '';
}

export function describeIssue(
  error: unknown,
  kind?: string | null,
  context: IssueContext = 'approval',
  code?: number,
): Issue {
  const text = errorText(error)
    .trim()
    .replace(/^Transaction failed:\s*/i, '');
  const isSwap = context === 'swap';
  const problem = (icon: IssueIcon, title: string, description: string): Issue => ({ icon, title, description });
  // A lost response takes precedence over other hints. No retry or assertion
  // that the funds stayed put, even when the underlying error was a timeout.
  if (
    kind === 'broadcast_unknown' ||
    kind === 'interrupted' ||
    /submission (?:is unconfirmed|could not be confirmed)|did not confirm submission|confirmation (?:is )?unknown|may (?:already )?have been (sent|submitted)/i.test(
      text,
    )
  ) {
    return problem(
      'uncertain',
      kind === 'interrupted' ? 'Request interrupted' : 'Confirmation unknown',
      isSwap
        ? 'This swap may have gone through. Check swap history before starting another swap.'
        : 'This transaction may have been sent. Check its status before making another request.',
    );
  }
  if (isSwap && kind === 'insufficient_swap_balance')
    return problem(
      'blocked',
      'Not enough ETH for the swap and network fee',
      'This attempt stopped before signing. Check any earlier swap in History, then review the available ETH before entering a new amount.',
    );
  if (context === 'quote' && text === 'Desktop cannot guarantee the quoted deposit amount.')
    return problem(
      'blocked',
      'This route needs a Desktop update',
      'Your Desktop version may reduce the deposit to cover gas. This route requires the exact amount. Choose another route or wait for an updated version of KeepKey Desktop.',
    );
  if (isSwap && text === 'Swap not started: another transaction is pending.')
    return problem(
      'blocked',
      'Another transaction is pending',
      'Nothing was signed. Wait for your pending Ethereum transaction to confirm, then get a new quote.',
    );
  if (isSwap && text === 'Swap not started: the ETH balance could not be checked.')
    return problem(
      'connection',
      'ETH balance unavailable',
      'Nothing was signed. Check your connection, then get a new quote.',
    );
  if (context === 'quote' && text === 'The quoted deposit differs from the requested amount.')
    return problem(
      'blocked',
      'Deposit amount mismatch',
      'Review a new quote before signing. The amount must match exactly.',
    );
  if (/KeepKey could not display the unlimited allowance/i.test(text))
    return problem(
      'blocked',
      'Unlimited approval could not be displayed',
      'Nothing was signed. Start the approval again and choose a spending limit in KeepKey or in the app.',
    );
  if (/Vault could not confirm the updated spending limit/i.test(text))
    return problem(
      'blocked',
      'Spending limit could not be verified',
      'Nothing was signed. Start a new approval in the app and review the token, spender and amount.',
    );
  if (kind === 'chain_execution_failed') {
    return problem(
      'failed',
      'Transaction failed on-chain',
      'The network reported a failed transaction. Check its details and any network fees in your history.',
    );
  }
  if (kind === 'reverted' || /execution reverted/i.test(text)) {
    const issue = problem(
      'blocked',
      'This transaction would fail',
      'The network rejected the simulation. Check the amount, permissions and any pending transactions.',
    );
    // Only a short contract error identifier is safe to carry through.
    const reason = text.match(/execution reverted:\s*([A-Z]{2,8}[0-9]{2,6})(?=[).\s]|$)/)?.[1];
    return reason ? { ...issue, reason } : issue;
  }
  if (
    kind === 'timeout' ||
    (/\b(?:timed out|timeout|expired)\b/i.test(text) &&
      !/pair|quote|blockhash|authentication|session|review/i.test(text))
  ) {
    return problem(
      'clock',
      'Request timed out',
      'KeepKey didn’t receive a response in time. Check the request status before trying again.',
    );
  }
  const declined =
    /^(?:Vault sign(?:-message|-offchain)? failed \(403\):\s*)?(?:\{\s*"error"\s*:\s*")?(?:signing rejected by user|user cancelled signing on device|signing cancelled by user|signing request declined|user (?:denied|rejected)(?: (?:the )?(?:request|transaction|signature|signing|message))?|you declined the signing request|request (?:was )?(?:cancelled|canceled|rejected by user))\.?(?:"\s*\})?$/i;
  if (kind === 'user_rejected' || code === 4001 || declined.test(text)) {
    return problem(
      'declined',
      isSwap ? 'Swap declined' : 'Request declined',
      isSwap
        ? 'The signing request ended without approval. You can close this message.'
        : 'KeepKey didn’t sign this request. No further action is needed.',
    );
  }
  if (context === 'panel')
    return problem(
      'failed',
      'Couldn’t load the panel',
      'Reopen the extension. If you were sending funds, check the transaction status first.',
    );
  if (context === 'status' && /load swap history/i.test(text))
    return problem(
      'connection',
      'History unavailable',
      'Open KeepKey Desktop and check the connection to load your swap history.',
    );
  if (context === 'status')
    return problem('uncertain', 'Status unavailable', 'Check swap history for updates before starting another swap.');
  if (/\b(?:locked|unlock|needs_pin)\b/i.test(text)) {
    return problem(
      'locked',
      'KeepKey is locked',
      'Unlock your device in KeepKey Desktop using the padlock beside the connection status.',
    );
  }
  if (/connect your keepkey device|no device connected/i.test(text))
    return problem(
      'connection',
      'Connect your KeepKey',
      'Connect your device by USB and check its status in KeepKey Desktop.',
    );
  if (/vault is not running|desktop is not running/i.test(text))
    return problem(
      'connection',
      'Open KeepKey Desktop',
      'Start KeepKey Desktop and check that the API Bridge is enabled.',
    );
  if (/no address available|no receive address/i.test(text)) {
    return problem(
      'blocked',
      'Wallet address missing',
      'Unlock your KeepKey in KeepKey Desktop, then enter the amount again to load the account and get a quote.',
    );
  }
  if (
    /\b401\b|unauthorized|pairing (?:expired|token is unavailable)|pair (?:your|with)|not paired|reconnect (?:your keepkey|the extension)/i.test(
      text,
    )
  ) {
    return problem(
      'connection',
      'Reconnect to Desktop',
      'Open KeepKey Desktop and pair the extension. Only approve a pairing you started.',
    );
  }
  if (/\b403\b|permission denied|access denied|forbidden|desktop declined|did not permit/i.test(text)) {
    return problem(
      'blocked',
      'Request blocked',
      'KeepKey Desktop didn’t allow this request. Check the connected app and its permissions in Desktop.',
    );
  }
  if (
    /no device|not connected|disconnected|connection failed|could not connect|failed to fetch|network error|vault (?:unavailable|is closed)|desktop (?:unavailable|is closed)|could not receive a reply/i.test(
      text,
    )
  ) {
    return problem(
      'connection',
      'Connection lost',
      'Check your device connection and open KeepKey Desktop. Check the request status before trying again.',
    );
  }
  if (
    code === 4200 ||
    /unsupported firmware|does not support the requested|firmware (?:cannot|can’t) sign|firmware update/i.test(text)
  ) {
    return problem(
      'blocked',
      'Device support required',
      'Check for a firmware update in KeepKey Desktop. This operation isn’t available on the connected device.',
    );
  }
  if (/insufficient|not enough (?:funds|balance|sol|eth)/i.test(text)) {
    return problem(
      'blocked',
      'Insufficient funds',
      'Check the available balance for this account. Leave enough to cover the network fee.',
    );
  }
  if (/blockhash.*expir|quote.*(?:expir|timed out)|expired quote|review.*expir/i.test(text)) {
    return problem(
      'clock',
      /quote/i.test(text) ? 'Quote expired' : 'Review expired',
      'Request fresh details and check the amount, recipient and fees again.',
    );
  }
  if (
    /mismatch|does not match|changed during review|fingerprint changed|vault blocked this|not bound to the reviewed|cannot verify|could not verify|could not be verified|unsafe|tamper|disagree/i.test(
      text,
    )
  ) {
    return problem(
      'blocked',
      'Verification stopped',
      'KeepKey couldn’t verify the transaction details. Don’t sign until you can confirm exactly what will change.',
    );
  }
  if (context === 'send' && text === 'Missing transfer details')
    return problem('blocked', 'Complete the transfer details', 'Enter both the amount and the recipient’s address.');
  if (/invalid (?:recipient|address)|invalid destination/i.test(text)) {
    return problem(
      'blocked',
      'Check the recipient',
      'Make sure the address is complete and belongs to the selected network.',
    );
  }
  if (/amount too small|invalid (?:sol )?amount|decimal places/i.test(text)) {
    return problem(
      'blocked',
      'Check the amount',
      'Enter a positive amount within the precision supported by this asset.',
    );
  }
  if (/do not support a memo/i.test(text))
    return problem(
      'blocked',
      'Memo not supported',
      'This transfer can’t include a memo. If the recipient requires one, don’t send.',
    );
  if (/swap endpoints are not available|swap review unavailable/i.test(text))
    return problem(
      'connection',
      'Swap support unavailable',
      'Check for an update to KeepKey Desktop before requesting a new quote.',
    );
  if (context === 'load')
    return problem(
      'connection',
      'Swaps unavailable',
      'Check that KeepKey Desktop is running, up to date and paired with the extension.',
    );
  if (context === 'quote' || /swap quote rejected/i.test(text))
    return problem('blocked', 'Quote unavailable', 'Check the token pair and amount, then request a new quote.');
  if (isSwap)
    return problem(
      'failed',
      'Couldn’t complete the swap',
      'Check swap history and the selected assets before requesting a new quote.',
    );
  return problem(
    'failed',
    context === 'send' ? 'Couldn’t complete the transfer' : 'Couldn’t complete the request',
    'Check your connection and review the request details. If you confirmed on your device, check the transaction status first.',
  );
}

// Never request third-party favicons or display the path, query or credentials.
// The background sets siteUrl from Chrome’s sender, not from the dApp.
export function requestHost(siteUrl?: string): string | undefined {
  if (!siteUrl || typeof siteUrl !== 'string') return;
  try {
    const url = new URL(siteUrl);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.host;
  } catch {
    /* Internal requests have no site. */
  }
  return undefined;
}

export function requestLabel(method: string | undefined): string {
  switch (method) {
    case 'transfer':
      return 'Send funds';
    case 'solana_signTransaction':
    case 'eth_signTransaction':
      return 'Sign transaction';
    case 'solana_signAndSendTransaction':
    case 'eth_sendTransaction':
      return 'Sign and send';
    case 'personal_sign':
    case 'eth_sign':
    case 'solana_signMessage':
    case 'solana_signOffchainMessage':
      return 'Sign message';
    case 'eth_signTypedData':
    case 'eth_signTypedData_v4':
      return 'Sign typed data';
    case 'wallet_switchEthereumChain':
      return 'Switch network';
    case 'wallet_addEthereumChain':
      return 'Add network';
    default:
      return 'Wallet request';
  }
}
