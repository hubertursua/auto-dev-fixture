import { sequentialIds, systemClock, type Clock } from '../clock.js';
import {
  err,
  ok,
  type AlreadyReversedError,
  type CannotReverseReversalError,
  type EntryNotFoundError,
  type InvalidAmountError,
  type Result,
} from '../errors.js';
import { validateAmount } from '../validation/amount.js';
import { balanceOf, type EntryDirection, type LedgerEntry } from './balance.js';

export interface EntryInput {
  readonly account: string;
  readonly direction: EntryDirection;
  readonly amount: number;
  readonly description: string;
}

export type ReverseEntryError =
  EntryNotFoundError | AlreadyReversedError | CannotReverseReversalError;

export interface Ledger {
  /** Adds an entry to the end of the ledger. Entries are never changed or removed. */
  append(input: EntryInput): Result<LedgerEntry, InvalidAmountError>;
  /**
   * Appends an entry that cancels out `entryId`: same account and amount, opposite
   * direction, described as `reversal of <entryId>`. The original entry is left as it is.
   * Each entry can be reversed once, and entries posted by `reverse` cannot be reversed.
   */
  reverse(entryId: string): Result<LedgerEntry, ReverseEntryError>;
  /** All entries in posting order, or only those for `account`. */
  entries(account?: string): readonly LedgerEntry[];
  balance(account: string): number;
}

export interface LedgerOptions {
  readonly clock?: Clock;
}

const opposite: Record<EntryDirection, EntryDirection> = { credit: 'debit', debit: 'credit' };

export function createLedger(options: LedgerOptions = {}): Ledger {
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('ent');
  const posted: LedgerEntry[] = [];
  const byId = new Map<string, LedgerEntry>();
  /** Ids of entries that have been reversed. */
  const reversed = new Set<string>();
  /** Ids of entries posted by `reverse`. */
  const reversals = new Set<string>();

  /** Posts an entry whose amount has already been validated. */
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
    byId.set(entry.id, entry);
    return entry;
  };

  return {
    append(input) {
      const amount = validateAmount(input.amount);
      if (!amount.ok) {
        return amount;
      }
      return ok(post({ ...input, amount: amount.value }));
    },

    reverse(entryId) {
      const original = byId.get(entryId);
      if (original === undefined) {
        return err({
          code: 'ENTRY_NOT_FOUND',
          message: `entry ${entryId} does not exist`,
          entryId,
        });
      }
      if (reversals.has(entryId)) {
        return err({
          code: 'CANNOT_REVERSE_REVERSAL',
          message: `entry ${entryId} is a reversal and cannot be reversed`,
          entryId,
        });
      }
      if (reversed.has(entryId)) {
        return err({
          code: 'ALREADY_REVERSED',
          message: `entry ${entryId} has already been reversed`,
          entryId,
        });
      }
      const entry = post({
        account: original.account,
        direction: opposite[original.direction],
        amount: original.amount,
        description: `reversal of ${entryId}`,
      });
      reversed.add(entryId);
      reversals.add(entry.id);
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
}
