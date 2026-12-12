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

/** Description given to the entries that post opening balances. */
export const OPENING_BALANCE_DESCRIPTION = 'Opening balance';

export interface LedgerOptions {
  readonly clock?: Clock;
  /**
   * Balance each account starts from, in minor units (for example, balances
   * carried over from another system). May be negative.
   *
   * Each non-zero opening balance is posted as the account's first entry when
   * the ledger is created: a credit for a positive balance, a debit for a
   * negative one, described as {@link OPENING_BALANCE_DESCRIPTION}. They are
   * posted in the object's key order. A zero balance posts no entry, since
   * entry amounts must be positive; the account's balance is 0 either way.
   *
   * @throws {Error} if any opening balance is not a safe integer. Nothing is
   *   posted in that case.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];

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

  for (const input of openingEntries(options.openingBalances)) {
    const result = ledger.append(input);
    if (!result.ok) {
      // Unreachable: openingEntries only yields positive safe integer amounts.
      throw new Error(
        `could not post opening balance for ${input.account}: ${result.error.message}`,
      );
    }
  }

  return ledger;
}

/**
 * Turns opening balances into the entries that post them. Checks every balance
 * before returning any, so an invalid one means nothing gets posted.
 */
function openingEntries(balances: Readonly<Record<string, number>> = {}): EntryInput[] {
  const inputs: EntryInput[] = [];
  for (const [account, balance] of Object.entries(balances)) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for account ${account} must be a safe integer, got ${String(balance)}`,
      );
    }
    if (balance !== 0) {
      inputs.push({
        account,
        direction: balance > 0 ? 'credit' : 'debit',
        amount: Math.abs(balance),
        description: OPENING_BALANCE_DESCRIPTION,
      });
    }
  }
  return inputs;
}
