/**
 * KeepKey Bitcoin Wallet Standard wallet (`bitcoin:connect`, `bitcoin:signTransaction`).
 *
 * Apps that read Bitcoin through the Wallet Standard (ShapeShift does, for MetaMask
 * and KeepKey) find it by name and chain. Accounts are the native segwit (BIP84)
 * receive address of each KeepKey account.
 */

import type { ChainType } from './types';
import { toProviderError } from './provider-error';

interface BitcoinAddress {
  address: string;
  publicKey: Uint8Array;
  purpose: 'payment';
  addressType: 'p2wpkh';
}

interface WalletAccount {
  address: string;
  publicKey: Uint8Array;
  chains: readonly string[];
  features: readonly string[];
}

type ChangeListener = (props: { accounts?: readonly WalletAccount[] }) => void;

const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], h => parseInt(h, 16));

export class KeepKeyBitcoinWallet {
  readonly version = '1.0.0' as const;
  readonly name = 'KeepKey';
  readonly icon: `data:image/${string}`;
  readonly chains = ['bitcoin:mainnet'] as const;

  #accounts: WalletAccount[] = [];
  #session = 0;
  readonly #listeners = new Set<ChangeListener>();

  constructor(
    private readonly walletRequest: (
      method: string,
      params: any[],
      chain: ChainType,
      callback: (error: any, result?: any) => void,
    ) => void,
    icon: `data:image/${string}`,
  ) {
    this.icon = icon;
  }

  get accounts(): readonly WalletAccount[] {
    return this.#accounts;
  }

  readonly features = {
    'standard:connect': {
      version: '1.0.0' as const,
      connect: async () => ({ accounts: (await this.#connect(), this.#accounts) }),
    },
    'standard:events': {
      version: '1.0.0' as const,
      on: (event: string, listener: ChangeListener) => {
        if (event === 'change') this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
      },
    },
    'bitcoin:connect': {
      version: '1.0.0' as const,
      connect: async (_input?: { purposes?: string[] }) => ({ addresses: await this.#connect() }),
    },
    'bitcoin:signTransaction': {
      version: '1.0.0' as const,
      signTransaction: async (_input: { psbt: string }): Promise<{ psbt: string }> => {
        throw toProviderError(
          { code: 4200, message: 'Bitcoin signing through the Wallet Standard is not supported yet' },
          'bitcoin:signTransaction failed',
        );
      },
    },
  };

  resetAccounts(): void {
    // Invalidate even an initial connect that has not returned yet.
    this.#session++;
    if (!this.#accounts.length) return;
    this.#accounts = [];
    this.#emitChange();
  }

  #emitChange() {
    this.#listeners.forEach(listener => {
      try {
        listener({ accounts: this.#accounts });
      } catch {
        // A page listener must not interrupt the other providers' reset.
      }
    });
  }

  #checkSession(session: number) {
    if (session !== this.#session)
      throw toProviderError({ code: 4100, message: 'Bitcoin wallet changed. Connect again.' });
  }

  async #connect(): Promise<BitcoinAddress[]> {
    const session = this.#session;
    try {
      const rows: { address: string; publicKey: string }[] = await this.#rpc('bitcoin_connect', []);
      this.#checkSession(session);
      const addresses = rows.map(r => ({
        address: r.address,
        publicKey: hexToBytes(r.publicKey),
        purpose: 'payment' as const,
        addressType: 'p2wpkh' as const,
      }));
      this.#accounts = addresses.map(a => ({
        address: a.address,
        publicKey: a.publicKey,
        chains: this.chains,
        features: ['bitcoin:signTransaction'],
      }));
      this.#emitChange();
      this.#checkSession(session);
      return addresses;
    } catch (error) {
      if (session === this.#session) this.resetAccounts();
      throw error;
    }
  }

  #rpc(method: string, params: any[]): Promise<any> {
    return new Promise((resolve, reject) => {
      this.walletRequest(method, params, 'bitcoin', (error, result) => {
        if (error) reject(toProviderError(error, `${method} failed`));
        else resolve(result);
      });
    });
  }
}
