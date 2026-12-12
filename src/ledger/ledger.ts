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

/** Description of the entries posted for {@link LedgerOptions.openingBalances}. */
export const OPENING_BALANCE_DESCRIPTION = 'opening balance';

export interface LedgerOptions {
  readonly clock?: Clock;
  /**
   * Balance each account starts from, in minor units (may be negative). Each
   * non-zero balance is posted as one of the ledger's first entries: a credit
   * for a positive balance, a debit for a negative one, described as
   * {@link OPENING_BALANCE_DESCRIPTION}. A zero balance posts nothing.
   * Entries follow `Object.entries` order, so integer-like account names come
   * first, in ascending order. Opening entries have no offsetting side, so
   * `netTotal` of the ledger's entries is the sum of the opening balances.
   * Throws if any balance is not a safe integer.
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
        `opening balance for account ${account} must be a safe integer number of minor units, got ${String(balance)}`,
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
