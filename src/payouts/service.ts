import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { defaultConfig, type Config } from '../config.js';
import {
  err,
  ok,
  type BelowMinimumPayoutError,
  type InsufficientFundsError,
  type InvalidAmountError,
  type InvalidTransitionError,
  type NotAmendableError,
  type PayoutNotFoundError,
  type Result,
  type WalletNotFoundError,
} from '../errors.js';
import type { Ledger } from '../ledger/ledger.js';
import { validateAmount } from '../validation/amount.js';
import type { WalletStore } from '../wallet/wallet.js';
import { isTerminal, transition, type Payout, type PayoutStatus } from './status.js';

export type RequestPayoutError =
  InvalidAmountError | BelowMinimumPayoutError | WalletNotFoundError | InsufficientFundsError;

export type UpdatePayoutError = PayoutNotFoundError | InvalidTransitionError;

export type AmendPayoutError =
  | InvalidAmountError
  | BelowMinimumPayoutError
  | PayoutNotFoundError
  | NotAmendableError
  | InsufficientFundsError;

export interface PayoutService {
  /** Reserves `amount` from the wallet and creates a pending payout. */
  request(walletId: string, amount: number): Result<Payout, RequestPayoutError>;
  approve(payoutId: string): Result<Payout, UpdatePayoutError>;
  startProcessing(payoutId: string): Result<Payout, UpdatePayoutError>;
  /** Marks the payout as sent and records it in the ledger. */
  markPaid(payoutId: string): Result<Payout, UpdatePayoutError>;
  /** Marks a processing payout as failed. The reserved funds stay held until it is retried or cancelled. */
  markFailed(payoutId: string): Result<Payout, UpdatePayoutError>;
  /** Puts a failed payout back to pending. */
  retry(payoutId: string): Result<Payout, UpdatePayoutError>;
  /** Cancels the payout and returns the reserved funds to the wallet. */
  cancel(payoutId: string): Result<Payout, UpdatePayoutError>;
  /**
   * Changes the amount of a pending or approved payout, reserving the extra from
   * the wallet or returning the excess to it.
   */
  amend(payoutId: string, amount: number): Result<Payout, AmendPayoutError>;
  get(payoutId: string): Payout | undefined;
  /** Payouts that have not reached a terminal status, oldest first. */
  listOpen(): readonly Payout[];
}

export interface PayoutServiceDeps {
  readonly wallets: WalletStore;
  readonly ledger: Ledger;
  readonly config?: Config;
  readonly clock?: Clock;
}

export function createPayoutService(deps: PayoutServiceDeps): PayoutService {
  const { wallets, ledger } = deps;
  const config = deps.config ?? defaultConfig;
  const clock = deps.clock ?? systemClock;
  const nextId = sequentialIds('po');
  const payouts = new Map<string, Payout>();

  const validatePayoutAmount = (
    amount: number,
  ): Result<number, InvalidAmountError | BelowMinimumPayoutError> => {
    const valid = validateAmount(amount);
    if (!valid.ok) {
      return valid;
    }
    if (valid.value < config.minPayoutAmount) {
      return err({
        code: 'BELOW_MINIMUM_PAYOUT',
        message: `payouts must be at least ${String(config.minPayoutAmount)}, got ${String(valid.value)}`,
        minimum: config.minPayoutAmount,
        requested: valid.value,
      });
    }
    return valid;
  };

  const notFound = (payoutId: string): PayoutNotFoundError => ({
    code: 'PAYOUT_NOT_FOUND',
    message: `payout ${payoutId} does not exist`,
    payoutId,
  });

  const settle = (payout: Payout, to: PayoutStatus): void => {
    if (to === 'cancelled') {
      const refund = wallets.deposit(payout.walletId, payout.amount);
      if (!refund.ok) {
        throw new Error(`could not refund payout ${payout.id}: ${refund.error.message}`);
      }
    }
    if (to === 'paid') {
      const entry = ledger.append({
        account: payout.walletId,
        direction: 'debit',
        amount: payout.amount,
        description: `payout ${payout.id}`,
      });
      if (!entry.ok) {
        throw new Error(`could not record payout ${payout.id}: ${entry.error.message}`);
      }
    }
  };

  const move = (payoutId: string, to: PayoutStatus): Result<Payout, UpdatePayoutError> => {
    const current = payouts.get(payoutId);
    if (current === undefined) {
      return err(notFound(payoutId));
    }
    const next = transition(current, to);
    if (!next.ok) {
      return next;
    }
    // Read the clock before moving money, so a throwing clock changes nothing.
    const updated: Payout = Object.freeze({ ...next.value, updatedAt: clock() });
    settle(current, to);
    payouts.set(payoutId, updated);
    return ok(updated);
  };

  return {
    request(walletId, amount) {
      const valid = validatePayoutAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      const now = clock();
      const reserved = wallets.withdraw(walletId, valid.value);
      if (!reserved.ok) {
        return reserved;
      }
      const payout: Payout = Object.freeze({
        id: nextId(),
        walletId,
        amount: valid.value,
        status: 'pending',
        requestedAt: now,
        updatedAt: now,
      });
      payouts.set(payout.id, payout);
      return ok(payout);
    },

    approve: (payoutId) => move(payoutId, 'approved'),
    startProcessing: (payoutId) => move(payoutId, 'processing'),
    markPaid: (payoutId) => move(payoutId, 'paid'),
    markFailed: (payoutId) => move(payoutId, 'failed'),
    retry: (payoutId) => move(payoutId, 'pending'),
    cancel: (payoutId) => move(payoutId, 'cancelled'),

    amend(payoutId, amount) {
      const valid = validatePayoutAmount(amount);
      if (!valid.ok) {
        return valid;
      }
      const current = payouts.get(payoutId);
      if (current === undefined) {
        return err(notFound(payoutId));
      }
      if (current.status !== 'pending' && current.status !== 'approved') {
        return err({
          code: 'NOT_AMENDABLE',
          message: `cannot amend payout ${payoutId} while it is ${current.status}`,
          payoutId,
          status: current.status,
        });
      }
      // Read the clock before moving money, so a throwing clock changes nothing.
      const updated: Payout = Object.freeze({
        ...current,
        amount: valid.value,
        updatedAt: clock(),
      });
      const difference = valid.value - current.amount;
      if (difference !== 0) {
        const adjusted =
          difference > 0
            ? wallets.withdraw(current.walletId, difference)
            : wallets.deposit(current.walletId, -difference);
        if (!adjusted.ok) {
          if (adjusted.error.code === 'INSUFFICIENT_FUNDS') {
            return err(adjusted.error);
          }
          throw new Error(`could not amend payout ${payoutId}: ${adjusted.error.message}`);
        }
      }
      payouts.set(payoutId, updated);
      return ok(updated);
    },

    get(payoutId) {
      return payouts.get(payoutId);
    },

    listOpen() {
      return [...payouts.values()].filter((payout) => !isTerminal(payout.status));
    },
  };
}
