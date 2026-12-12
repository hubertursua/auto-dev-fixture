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
   * Starting balance per account, in minor units (may be negative), e.g. for
   * accounts migrated from another system. An account's balance starts from
   * this figure instead of 0 and entries move it from there. Opening balances
   * are not entries: they do not appear in `entries()`.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];
  const opening = readOpeningBalances(options.openingBalances);

  return {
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
      return (opening.get(account) ?? 0) + balanceOf(posted, account);
    },
  };
}

/** Copies the opening balances, throwing if any is not a safe integer. */
function readOpeningBalances(
  balances: Readonly<Record<string, number>> | undefined,
): ReadonlyMap<string, number> {
  const opening = new Map<string, number>();
  for (const [account, balance] of Object.entries(balances ?? {})) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for account ${account} must be a safe integer number of minor units, got ${String(balance)}`,
      );
    }
    opening.set(account, balance);
  }
  return opening;
}
