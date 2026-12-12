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
   * Balance each account starts from, in minor units (may be negative), for
   * accounts carried over from another system. Each non-zero balance is posted
   * as an `Opening balance` entry when the ledger is created: a credit if
   * positive, a debit if negative. A balance that isn't a safe integer throws.
   */
  readonly openingBalances?: Readonly<Record<string, number>>;
}

const OPENING_BALANCE_DESCRIPTION = 'Opening balance';

function openingEntries(openingBalances: Readonly<Record<string, number>>): EntryInput[] {
  const inputs: EntryInput[] = [];
  for (const [account, balance] of Object.entries(openingBalances)) {
    if (!Number.isSafeInteger(balance)) {
      throw new Error(
        `opening balance for account ${account} must be a safe integer number of minor units, got ${String(balance)}`,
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

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];
  const opening = openingEntries(options.openingBalances ?? {});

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

  for (const input of opening) {
    const entry = ledger.append(input);
    if (!entry.ok) {
      throw new Error(
        `could not post opening balance for account ${input.account}: ${entry.error.message}`,
      );
    }
  }
  return ledger;
}
