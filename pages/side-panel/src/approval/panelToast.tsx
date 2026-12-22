import { Toast, type ToastMessage } from '@chakra-ui/react';
import { IssueNotice } from './RequestIssue';
import { describeIssue, type Issue } from './issueDescription';

export function balanceIssue(error: unknown): Issue {
  const issue = describeIssue(error);
  if (issue.icon === 'locked' || issue.title === 'Reconnect to Desktop') return issue;
  return {
    icon: 'connection',
    title: 'Couldn’t load balances',
    description: 'Check that KeepKey Desktop is open and connected, then refresh your balances.',
  };
}

// Only the side panel's own titles select copy. Never display RPC bodies,
// provider instructions or raw exceptions from a toast's description.
const guidance = new Map<string, string>([
  ['Couldn’t load the active wallet', 'Connect and unlock your KeepKey in Vault, then try again.'],
  ['Could not confirm wallet data was cleared', 'Some cached accounts may remain. Retry before using another KeepKey.'],
  ["Couldn't switch network", 'Check the selected network in KeepKey Desktop before sending funds.'],
  ['Error switching account', 'Select the account again and verify the receive address on your device.'],
  ['Failed to add account', 'Check the network and your device connection, then try adding the account again.'],
  ['Failed to remove account', 'Refresh the account list before trying to remove it again.'],
  ['Failed to add network', 'Check the network settings and the connection to KeepKey Desktop.'],
  ['Fill all required fields', 'Enter a network name, chain ID, RPC URL and currency symbol.'],
  ['Name and URL are required', 'Enter the app name and its website address.'],
  ['Failed to add dApp', 'Check the website address and try saving the app again.'],
  ['Copy failed', 'Focus the side panel and try copying again.'],
  ['Failed to toggle testnets', 'Check your connection to Desktop, then try changing the testnet setting again.'],
  ['Clear failed', 'Reopen the extension and check which settings are still saved.'],
  ['Reset Failed', 'Reopen the side panel and check your settings before trying again.'],
  ['Could not save fee choice', 'Review the selected fee and save it again before approving.'],
  ['Custom fees must be positive numbers', 'Enter a value above zero for each fee.'],
]);

export const renderPanelToast: ToastMessage = props => {
  if (props.status !== 'error' && props.status !== 'warning') return <Toast {...props} />;
  const title = typeof props.title === 'string' ? props.title : '';
  let issue: Issue;
  const description = guidance.get(title);
  if (description) issue = { icon: 'blocked', title, description };
  else if (title === 'Couldn’t load balances') issue = balanceIssue(props.description);
  else if (['Error', 'Initialization Error', 'Refresh Error'].includes(title))
    issue = {
      icon: 'connection',
      title: 'Network list unavailable',
      description: 'Refresh the network list and check which networks are enabled.',
    };
  else
    issue = {
      icon: 'failed',
      title: 'Couldn’t complete this action',
      description: 'Check the current state in KeepKey Desktop before trying again.',
    };
  return <IssueNotice issue={issue} onClose={props.onClose} />;
};
