import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { ok, type InvalidAmountError, type Result } from '../errors.js';
import { validateAmount } from '../validation/amount.js';
import { balanceOf, type EntryDirection, type LedgerEntry } from './balance.js';

export interface EntryInput {
  readonly account: string;
  readonly direction: EntryDirection;
  readonly amount: number;
  readonly description: string;
}

export interface Ledger {
  /** Adds an entry to the end of the ledger. Entries are never changed or removed. */
  append(input: EntryInput): Result<LedgerEntry, InvalidAmountError>;
  /** All entries in posting order, or only those for `account`. */
  entries(account?: string): readonly LedgerEntry[];
  balance(account: string): number;
}

export interface LedgerOptions {
  readonly clock?: Clock;
  /**
   * Balance each account starts with, in minor units (may be negative). Each
   * non-zero balance is posted as an `Opening balance` entry when the ledger is
   * created, in key order: a credit if positive, a debit if negative.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

/** Description of the entries posted for `LedgerOptions.openingBalances`. */
const OPENING_BALANCE_DESCRIPTION = 'Opening balance';

/**
 * Creates an empty ledger, or one seeded with `options.openingBalances`.
 *
 * @throws Error if an opening balance is not a safe integer.
 */
export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];

  const openingBalances = Object.entries(options.openingBalances ?? {});
  for (const [account, balance] of openingBalances) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for ${account} must be a safe integer, got ${String(balance)}`,
      );
    }
  }

  const ledger: Ledger = {
    append(input) {
      const amount = validateAmount(input.amount);
      if (!amount.ok) {
        return amount;
      }
      const entry: LedgerEntry = Object.freeze({
        id: nextId(),
        sequence: posted.length + 1,
        account: input.account,
        direction: input.direction,
        amount: amount.value,
        description: input.description,
        postedAt: clock(),
      });
      posted.push(entry);
      return ok(entry);
    },

    entries(account) {
      const selected =
        account === undefined ? posted : posted.filter((entry) => entry.account === account);
      return Object.freeze([...selected]);
    },

    balance(account) {
      return balanceOf(posted, account);
    },
  };

  for (const [account, balance] of openingBalances) {
    if (balance === 0) {
      continue;
    }
    // A non-zero safe integer's magnitude is a valid amount, so this cannot fail.
    ledger.append({
      account,
      direction: balance > 0 ? 'credit' : 'debit',
      amount: Math.abs(balance),
      description: OPENING_BALANCE_DESCRIPTION,
    });
  }

  return ledger;
}
