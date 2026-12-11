import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { defaultConfig, type Config } from '../config.js';
import {
  err,
  ok,
  type BelowMinimumPayoutError,
  type InsufficientFundsError,
  type InvalidAmountError,
  type InvalidTransitionError,
  type NotReturnableError,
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

export type ReturnPayoutError = PayoutNotFoundError | NotReturnableError;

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
  /** Cancels a payout that hasn't been paid and returns the reserved funds to the wallet. */
  cancel(payoutId: string): Result<Payout, UpdatePayoutError>;
  /**
   * Records that the bank sent a paid payout back (closed account, wrong details).
   * Puts the amount back in the wallet and credits the ledger to offset the payout's
   * debit. The payout stays `paid` and its debit stays in the ledger. Works only on a
   * paid payout, and only once per payout.
   */
  markReturned(payoutId: string): Result<Payout, ReturnPayoutError>;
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
  /** Ids of paid payouts the bank has sent back. They keep their `paid` status. */
  const returned = new Set<string>();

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

  const notFound = (payoutId: string): PayoutNotFoundError => ({
    code: 'PAYOUT_NOT_FOUND',
    message: `payout ${payoutId} does not exist`,
    payoutId,
  });

  const move = (payoutId: string, to: PayoutStatus): Result<Payout, UpdatePayoutError> => {
    const current = payouts.get(payoutId);
    if (current === undefined) {
      return err(notFound(payoutId));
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
      const reserved = wallets.withdraw(walletId, valid.value);
      if (!reserved.ok) {
        return reserved;
      }
      const now = clock();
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

    markReturned(payoutId) {
      const current = payouts.get(payoutId);
      if (current === undefined) {
        return err(notFound(payoutId));
      }
      // A return is not a status change: the payout stays `paid` (and its debit stays in
      // the ledger) because finance reports on paid payouts. We remember returned ids so
      // the money can only go back once.
      if (current.status !== 'paid' || returned.has(payoutId)) {
        return err({
          code: 'NOT_RETURNABLE',
          message:
            current.status === 'paid'
              ? `payout ${payoutId} has already been returned`
              : `payout ${payoutId} is ${current.status}; only a paid payout can be returned`,
          payoutId,
          status: current.status,
        });
      }
      const refund = wallets.deposit(current.walletId, current.amount);
      if (!refund.ok) {
        throw new Error(`could not refund payout ${current.id}: ${refund.error.message}`);
      }
      const entry = ledger.append({
        account: current.walletId,
        direction: 'credit',
        amount: current.amount,
        description: `payout ${current.id} returned`,
      });
      if (!entry.ok) {
        throw new Error(`could not record return of payout ${current.id}: ${entry.error.message}`);
      }
      returned.add(payoutId);
      return ok(current);
    },

    get(payoutId) {
      return payouts.get(payoutId);
    },

    listOpen() {
      return [...payouts.values()].filter((payout) => !isTerminal(payout.status));
    },
  };
}
