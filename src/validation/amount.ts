import { err, ok, type InvalidAmountError, type Result } from '../errors.js';

/** Accepts a positive, safe integer amount in minor units. */
export function validateAmount(amount: number): Result<number, InvalidAmountError> {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return err({
      code: 'INVALID_AMOUNT',
      message: `amount must be a positive integer number of minor units, got ${String(amount)}`,
      amount,
    });
  }
  return ok(amount);
}

/**
 * Accepts a non-negative, safe integer amount in minor units. Used for ledger
 * entries, where 0 records a waived fee. Wallets and payouts use
 * {@link validateAmount}, which still rejects 0.
 */
export function validateEntryAmount(amount: number): Result<number, InvalidAmountError> {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    return err({
      code: 'INVALID_AMOUNT',
      message: `amount must be a non-negative integer number of minor units, got ${String(amount)}`,
      amount,
    });
  }
  return ok(amount);
}
