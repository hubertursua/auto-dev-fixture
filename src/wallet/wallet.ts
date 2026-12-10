import { defaultConfig, type Config } from '../config.js';
import {
  err,
  ok,
  type BelowMinimumDepositError,
  type InsufficientFundsError,
  type InvalidAmountError,
  type Result,
  type WalletExistsError,
  type WalletNotFoundError,
} from '../errors.js';
import { validateAmount } from '../validation/amount.js';

export interface Wallet {
  readonly id: string;
  /** Available balance in minor units. Never negative. */
  readonly balance: number;
}

export interface WalletStore {
  open(walletId: string): Result<Wallet, WalletExistsError>;
  get(walletId: string): Result<Wallet, WalletNotFoundError>;
  /** Adds new money to the wallet. Amounts below the configured `minDepositAmount` are rejected. */
  deposit(
    walletId: string,
    amount: number,
  ): Result<Wallet, InvalidAmountError | BelowMinimumDepositError | WalletNotFoundError>;
  /**
   * Returns money to the wallet that previously left it (for example a cancelled payout).
   * Not subject to the deposit minimum.
   */
  refund(
    walletId: string,
    amount: number,
  ): Result<Wallet, InvalidAmountError | WalletNotFoundError>;
  withdraw(
    walletId: string,
    amount: number,
  ): Result<Wallet, InvalidAmountError | WalletNotFoundError | InsufficientFundsError>;
}

export interface WalletStoreOptions {
  readonly config?: Config;
}

function notFound(walletId: string): WalletNotFoundError {
  return { code: 'WALLET_NOT_FOUND', message: `wallet ${walletId} does not exist`, walletId };
}

export function createWalletStore(options: WalletStoreOptions = {}): WalletStore {
  const config = options.config ?? defaultConfig;
  const balances = new Map<string, number>();

  const snapshot = (id: string, balance: number): Wallet => Object.freeze({ id, balance });

  const credit = (walletId: string, amount: number): Result<Wallet, WalletNotFoundError> => {
    const balance = balances.get(walletId);
    if (balance === undefined) {
      return err(notFound(walletId));
    }
    const updated = balance + amount;
    balances.set(walletId, updated);
    return ok(snapshot(walletId, updated));
  };

  return {
    open(walletId) {
      if (balances.has(walletId)) {
        return err({
          code: 'WALLET_EXISTS',
          message: `wallet ${walletId} already exists`,
          walletId,
        });
      }
      balances.set(walletId, 0);
      return ok(snapshot(walletId, 0));
    },

    get(walletId) {
      const balance = balances.get(walletId);
      return balance === undefined ? err(notFound(walletId)) : ok(snapshot(walletId, balance));
    },

    deposit(walletId, amount) {
      const valid = validateAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      if (valid.value < config.minDepositAmount) {
        return err({
          code: 'BELOW_MINIMUM_DEPOSIT',
          message: `deposits must be at least ${String(config.minDepositAmount)}, got ${String(valid.value)}`,
          minimum: config.minDepositAmount,
          requested: valid.value,
        });
      }
      return credit(walletId, valid.value);
    },

    refund(walletId, amount) {
      const valid = validateAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      return credit(walletId, valid.value);
    },

    withdraw(walletId, amount) {
      const valid = validateAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      const balance = balances.get(walletId);
      if (balance === undefined) {
        return err(notFound(walletId));
      }
      if (valid.value > balance) {
        return err({
          code: 'INSUFFICIENT_FUNDS',
          message: `wallet ${walletId} has ${String(balance)} available, ${String(valid.value)} requested`,
          available: balance,
          requested: valid.value,
        });
      }
      const updated = balance - valid.value;
      balances.set(walletId, updated);
      return ok(snapshot(walletId, updated));
    },
  };
}
