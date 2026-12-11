import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { defaultConfig, type Config } from '../config.js';
import {
  err,
  ok,
  type BelowMinimumPayoutError,
  type InsufficientFundsError,
  type InvalidAmountError,
  type InvalidTransitionError,
  type PayoutLimitExceededError,
  type PayoutNotFoundError,
  type Result,
  type WalletNotFoundError,
} from '../errors.js';
import type { Ledger } from '../ledger/ledger.js';
import { validateAmount } from '../validation/amount.js';
import type { WalletStore } from '../wallet/wallet.js';
import { isTerminal, transition, type Payout, type PayoutStatus } from './status.js';

export type RequestPayoutError =
  | InvalidAmountError
  | BelowMinimumPayoutError
  | PayoutLimitExceededError
  | WalletNotFoundError
  | InsufficientFundsError;

export type UpdatePayoutError = PayoutNotFoundError | InvalidTransitionError;

export interface PayoutService {
  /**
   * Reserves `amount` from the wallet and creates a pending payout. When
   * `payoutLimit` is set, the wallet's non-cancelled payouts requested this UTC
   * day plus `amount` must not exceed it.
   */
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

/** `YYYY-MM-DD` of `date` in UTC. */
const utcDay = (date: Date): string => date.toISOString().slice(0, 10);

export function createPayoutService(deps: PayoutServiceDeps): PayoutService {
  const { wallets, ledger } = deps;
  const config = deps.config ?? defaultConfig;
  const clock = deps.clock ?? systemClock;
  const nextId = sequentialIds('po');
  const payouts = new Map<string, Payout>();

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
      return err({
        code: 'PAYOUT_NOT_FOUND',
        message: `payout ${payoutId} does not exist`,
        payoutId,
      });
    }
    const next = transition(current, to);
    if (!next.ok) {
      return next;
    }
    settle(current, to);
    const updated: Payout = Object.freeze({ ...next.value, updatedAt: clock() });
    payouts.set(payoutId, updated);
    return ok(updated);
  };

  /** Total of the wallet's non-cancelled payouts requested on the same UTC day as `at`. */
  const requestedOnDay = (walletId: string, at: Date): number => {
    const day = utcDay(at);
    let total = 0;
    for (const payout of payouts.values()) {
      if (
        payout.walletId === walletId &&
        payout.status !== 'cancelled' &&
        utcDay(payout.requestedAt) === day
      ) {
        total += payout.amount;
      }
    }
    return total;
  };

  return {
    request(walletId, amount) {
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
      const now = clock();
      if (config.payoutLimit !== undefined) {
        const requestedToday = requestedOnDay(walletId, now);
        if (requestedToday + valid.value > config.payoutLimit) {
          return err({
            code: 'PAYOUT_LIMIT_EXCEEDED',
            message: `wallet ${walletId} has requested ${String(requestedToday)} today; another ${String(valid.value)} would exceed the daily limit of ${String(config.payoutLimit)}`,
            limit: config.payoutLimit,
            requested: valid.value,
            requestedToday,
          });
        }
      }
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

    get(payoutId) {
      return payouts.get(payoutId);
    },

    listOpen() {
      return [...payouts.values()].filter((payout) => !isTerminal(payout.status));
    },
  };
}
