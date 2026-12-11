import {
  err,
  ok,
  type InsufficientFundsError,
  type InvalidAmountError,
  type Result,
  type UnsupportedCurrencyError,
  type WalletExistsError,
  type WalletNotFoundError,
} from '../errors.js';
import { defaultConfig, type Config } from '../config.js';
import { resolveCurrency } from '../currency.js';
import { validateAmount } from '../validation/amount.js';

export interface Wallet {
  readonly id: string;
  /** ISO 4217 code of the currency the wallet holds. Fixed when the wallet is opened. */
  readonly currency: string;
  /** Available balance in minor units. Never negative. */
  readonly balance: number;
}

export interface WalletStore {
  /**
   * Opens an empty wallet in `currency` (default: the default currency). An
   * unsupported currency fails with UNSUPPORTED_CURRENCY and opens nothing.
   */
  open(
    walletId: string,
    currency?: string,
  ): Result<Wallet, WalletExistsError | UnsupportedCurrencyError>;
  get(walletId: string): Result<Wallet, WalletNotFoundError>;
  deposit(
    walletId: string,
    amount: number,
  ): Result<Wallet, InvalidAmountError | WalletNotFoundError>;
  withdraw(
    walletId: string,
    amount: number,
  ): Result<Wallet, InvalidAmountError | WalletNotFoundError | InsufficientFundsError>;
}

function notFound(walletId: string): WalletNotFoundError {
  return { code: 'WALLET_NOT_FOUND', message: `wallet ${walletId} does not exist`, walletId };
}

export interface WalletStoreOptions {
  readonly config?: Config;
}

interface WalletState {
  readonly currency: string;
  readonly balance: number;
}

export function createWalletStore(options: WalletStoreOptions = {}): WalletStore {
  const config = options.config ?? defaultConfig;
  const wallets = new Map<string, WalletState>();

  const snapshot = (id: string, state: WalletState): Wallet =>
    Object.freeze({ id, currency: state.currency, balance: state.balance });

  const update = (id: string, state: WalletState, balance: number): Wallet => {
    const next = { currency: state.currency, balance };
    wallets.set(id, next);
    return snapshot(id, next);
  };

  return {
    open(walletId, currency) {
      const resolved = resolveCurrency(config, currency);
      if (!resolved.ok) {
        return resolved;
      }
      if (wallets.has(walletId)) {
        return err({
          code: 'WALLET_EXISTS',
          message: `wallet ${walletId} already exists`,
          walletId,
        });
      }
      const state = { currency: resolved.value, balance: 0 };
      wallets.set(walletId, state);
      return ok(snapshot(walletId, state));
    },

    get(walletId) {
      const state = wallets.get(walletId);
      return state === undefined ? err(notFound(walletId)) : ok(snapshot(walletId, state));
    },

    deposit(walletId, amount) {
      const valid = validateAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      const state = wallets.get(walletId);
      if (state === undefined) {
        return err(notFound(walletId));
      }
      return ok(update(walletId, state, state.balance + valid.value));
    },

    withdraw(walletId, amount) {
      const valid = validateAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      const state = wallets.get(walletId);
      if (state === undefined) {
        return err(notFound(walletId));
      }
      const balance = state.balance;
      if (valid.value > balance) {
        return err({
          code: 'INSUFFICIENT_FUNDS',
          message: `wallet ${walletId} has ${String(balance)} available, ${String(valid.value)} requested`,
          available: balance,
          requested: valid.value,
        });
      }
      return ok(update(walletId, state, balance - valid.value));
    },
  };
}
