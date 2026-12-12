import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { ok, type InvalidAmountError, type Result } from '../errors.js';
import { validateAmount } from '../validation/amount.js';
import { balanceOf, type EntryDirection, type LedgerEntry } from './balance.js';

/** Description of the entries `createLedger` posts for `openingBalances`. */
export const OPENING_BALANCE_DESCRIPTION = 'Opening balance';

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
   * Balance each account starts from, in minor units (may be negative). Each
   * non-zero balance is posted as the ledger's first entries: a credit, or a
   * debit of its absolute value, described as `OPENING_BALANCE_DESCRIPTION`.
   * They are posted in the object's key order, so integer-like account names
   * ('42') come first, in ascending order. These entries have no balancing
   * contra entry, so `netTotal` of the ledger is the sum of the opening balances.
   * A value that isn't a safe integer throws.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];

  const openingBalances = Object.entries(options.openingBalances ?? {});
  for (const [account, balance] of openingBalances) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for ${account} must be a safe integer number of minor units, got ${String(balance)}`,
      );
    }
  }

  function post(input: EntryInput): LedgerEntry {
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
  }

  for (const [account, balance] of openingBalances) {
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
      return ok(
        post({
          account: input.account,
          direction: input.direction,
          amount: amount.value,
          description: input.description,
        }),
      );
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
