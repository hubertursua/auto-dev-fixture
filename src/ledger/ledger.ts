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
   * non-zero figure is posted when the ledger is created, before any other
   * entry: a credit for a positive balance, a debit for a negative one, with
   * the description {@link OPENING_BALANCE_DESCRIPTION}. They are posted in
   * the object's key order, which lists integer-like keys ("100") first, in
   * ascending order, then the rest in insertion order.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

/** Description of the entries that post opening balances. */
export const OPENING_BALANCE_DESCRIPTION = 'opening balance';

function assertOpeningBalances(openings: readonly (readonly [string, number])[]): void {
  for (const [account, balance] of openings) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for ${account} must be an integer number of minor units, got ${String(balance)}`,
      );
    }
  }
}

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const openings = Object.entries(options.openingBalances ?? {});
  assertOpeningBalances(openings);

  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];

  const post = (input: EntryInput): LedgerEntry => {
    const entry: LedgerEntry = Object.freeze({
      id: nextId(),
      sequence: posted.length + 1,
      account: input.account,
      direction: input.direction,
      amount: input.amount,
      description: input.description,
      postedAt: clock(),
    });
    posted.push(entry);
    return entry;
  };

  for (const [account, balance] of openings) {
    if (balance !== 0) {
      post({
        account,
        direction: balance > 0 ? 'credit' : 'debit',
        amount: Math.abs(balance),
        description: OPENING_BALANCE_DESCRIPTION,
      });
    }
  }

  return {
    append(input) {
      const amount = validateAmount(input.amount);
      if (!amount.ok) {
        return amount;
      }
      return ok(post({ ...input, amount: amount.value }));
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
}
