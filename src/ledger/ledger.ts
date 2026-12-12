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
   * this figure instead of 0 and entries move it from there.
   *
   * Each non-zero opening balance is posted as the ledger's first entries, in
   * the object's key order, with the description {@link OPENING_BALANCE_DESCRIPTION}:
   * a credit for a positive balance, a debit for a negative one. A zero
   * opening balance posts nothing, since an entry amount must be positive.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

/** Description of the entries posted for `openingBalances`. */
export const OPENING_BALANCE_DESCRIPTION = 'Opening balance';

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];
  const opening = readOpeningBalances(options.openingBalances);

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

  for (const [account, balance] of opening) {
    if (balance === 0) {
      continue;
    }
    // Cannot fail: the balance is a non-zero safe integer, so its magnitude is a valid amount.
    ledger.append({
      account,
      direction: balance > 0 ? 'credit' : 'debit',
      amount: Math.abs(balance),
      description: OPENING_BALANCE_DESCRIPTION,
    });
  }

  return ledger;
}

/**
 * Copies the opening balances, throwing if any is not a safe integer. All are
 * checked before any is posted, so a bad one leaves nothing half-applied.
 */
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
