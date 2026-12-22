export const ETH_CAIP = 'eip155:1/slip44:60';

export type EthFunding = {
  address: string;
  accountIndex: number;
  balance: string;
  swapReserve: string;
};

// The displayed portfolio amount is rounded. Use the wallet's decimal strings
// for comparisons, Max and 50% so a shortcut can never round up past the balance.
function wei(value: string): bigint | null {
  if (typeof value !== 'string' || !/^(?:\d{1,60}(?:\.\d{1,18})?|\.\d{1,18})$/.test(value)) return null;
  const [units, fraction = ''] = value.split('.');
  return BigInt(units + fraction.padEnd(18, '0'));
}

function eth(value: bigint) {
  const digits = value.toString().padStart(19, '0');
  const fraction = digits.slice(-18).replace(/0+$/, '');
  return digits.slice(0, -18) + (fraction ? '.' + fraction : '');
}

export function readEthFunding(
  reply: EthFunding & { error?: string },
  accountIndex: number,
  address?: string,
): EthFunding | null {
  if (
    !reply ||
    reply.error ||
    typeof reply.address !== 'string' ||
    !Number.isSafeInteger(accountIndex) ||
    accountIndex < 0 ||
    !/^0x[0-9a-fA-F]{40}$/.test(reply.address) ||
    reply.accountIndex !== accountIndex ||
    (address && reply.address.toLowerCase() !== address.toLowerCase()) ||
    wei(reply.balance) === null ||
    !(wei(reply.swapReserve) ?? 0n)
  )
    return null;
  return reply;
}

export function ethSwapAmounts(funding: EthFunding, amount: string) {
  const balance = wei(funding.balance)!;
  const reserve = wei(funding.swapReserve)!;
  const max = balance > reserve ? balance - reserve : 0n;
  const value = wei(amount);
  return {
    max: eth(max),
    half: eth(balance / 2n),
    tooHigh: value !== null && value > max,
    invalid: !!amount && value === null,
  };
}

export async function fetchEthFunding(accountIndex: number, address?: string) {
  try {
    const reply = await chrome.runtime.sendMessage({
      type: 'GET_EVM_BALANCE',
      networkId: 'eip155:1',
      forSwap: true,
      address,
      accountIndex,
    });
    return readEthFunding(reply, accountIndex, address);
  } catch {
    return null;
  }
}
