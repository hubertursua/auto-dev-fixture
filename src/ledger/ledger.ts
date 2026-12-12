import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { ok, type InvalidAmountError, type Result } from '../errors.js';
import { validateAmount } from '../validation/amount.js';
import { balanceOf, type EntryDirection, type LedgerEntry } from './balance.js';

/** Description of the entries {@link createLedger} posts for `openingBalances`. */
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
   * Balance, in minor units, that each account starts from; it may be negative.
   * Each non-zero balance is posted as the ledger's first entries, in
   * `Object.entries` order (integer-like account keys such as `'100'` come
   * first, ascending, then the rest in insertion order): a credit for a positive balance, a debit for a negative
   * one, described {@link OPENING_BALANCE_DESCRIPTION}. A balance of 0 posts
   * nothing. `createLedger` throws if any balance is not a safe integer.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

function assertOpeningBalances(openingBalances: Readonly<Record<string, number>>): void {
  for (const [account, balance] of Object.entries(openingBalances)) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for account ${account} must be a safe integer, got ${String(balance)}`,
      );
    }
  }
}

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const openingBalances = options.openingBalances ?? {};
  assertOpeningBalances(openingBalances);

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

  for (const [account, balance] of Object.entries(openingBalances)) {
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
