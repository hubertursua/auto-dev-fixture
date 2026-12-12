import { describe, expect, it } from 'vitest';
import { createLedger } from '../../src/ledger/ledger.js';

const postedAt = new Date('2025-03-01T12:00:00Z');
const clock = () => postedAt;

describe('ledger', () => {
  it('appends entries with an id, sequence and posting time', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
    const second = ledger.append({
      account: 'a',
      direction: 'debit',
      amount: 40,
      description: 'fee',
    });
    expect(second).toEqual({
      ok: true,
      value: {
        id: 'ent_2',
        sequence: 2,
        account: 'a',
        direction: 'debit',
        amount: 40,
        description: 'fee',
        postedAt,
      },
    });
  });

  it('rejects an invalid amount without appending', () => {
    const ledger = createLedger({ clock });
    const result = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: -1,
      description: '',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_AMOUNT' } });
    expect(ledger.entries()).toHaveLength(0);
  });

  it('filters entries by account in posting order', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 1, description: 'first' });
    ledger.append({ account: 'b', direction: 'credit', amount: 2, description: 'other' });
    ledger.append({ account: 'a', direction: 'credit', amount: 3, description: 'second' });
    expect(ledger.entries('a').map((e) => e.description)).toEqual(['first', 'second']);
    expect(ledger.entries()).toHaveLength(3);
  });

  it('does not let callers change posted entries', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
    const entries = ledger.entries();
    expect(Object.isFrozen(entries)).toBe(true);
    expect(Object.isFrozen(entries[0])).toBe(true);
    expect(() => (entries as unknown[]).push({})).toThrow(TypeError);
    expect(ledger.entries()).toHaveLength(1);
  });

  it('reports the balance from its entries', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 500, description: '' });
    ledger.append({ account: 'a', direction: 'debit', amount: 120, description: '' });
    expect(ledger.balance('a')).toBe(380);
    expect(ledger.balance('b')).toBe(0);
  });

  describe('opening balances', () => {
    it('posts each opening balance as an entry, credits for positive and debits for negative', () => {
      const ledger = createLedger({ clock, openingBalances: { acct_1: 5_000, acct_2: -1_200 } });
      expect(ledger.entries()).toEqual([
        {
          id: 'ent_1',
          sequence: 1,
          account: 'acct_1',
          direction: 'credit',
          amount: 5_000,
          description: 'Opening balance',
          postedAt,
        },
        {
          id: 'ent_2',
          sequence: 2,
          account: 'acct_2',
          direction: 'debit',
          amount: 1_200,
          description: 'Opening balance',
          postedAt,
        },
      ]);
      expect(ledger.balance('acct_1')).toBe(5_000);
      expect(ledger.balance('acct_2')).toBe(-1_200);
      expect(ledger.balance('acct_3')).toBe(0);
    });

    it('moves the balance from the opening figure with later entries', () => {
      const ledger = createLedger({ clock, openingBalances: { acct_1: 5_000, acct_2: -1_200 } });
      const next = ledger.append({
        account: 'acct_1',
        direction: 'credit',
        amount: 300,
        description: 'top up',
      });
      ledger.append({ account: 'acct_1', direction: 'debit', amount: 1_000, description: 'fee' });
      ledger.append({ account: 'acct_2', direction: 'credit', amount: 200, description: '' });
      expect(next).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
      expect(ledger.balance('acct_1')).toBe(4_300);
      expect(ledger.balance('acct_2')).toBe(-1_000);
      expect(ledger.entries('acct_1').map((e) => e.description)).toEqual([
        'Opening balance',
        'top up',
        'fee',
      ]);
    });

    it('posts no entry for a zero opening balance', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 0, b: 7 } });
      expect(ledger.entries()).toEqual([
        expect.objectContaining({ id: 'ent_1', sequence: 1, account: 'b', amount: 7 }),
      ]);
      expect(ledger.balance('a')).toBe(0);
    });

    it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, -(2 ** 53), 2 ** 53])(
      'throws for an opening balance of %s',
      (balance) => {
        expect(() => createLedger({ clock, openingBalances: { ok: 100, bad: balance } })).toThrow(
          /opening balance for bad must be a safe integer/,
        );
      },
    );

    it('accepts the largest safe integers in either direction', () => {
      const ledger = createLedger({
        clock,
        openingBalances: { hi: Number.MAX_SAFE_INTEGER, lo: Number.MIN_SAFE_INTEGER },
      });
      expect(ledger.balance('hi')).toBe(Number.MAX_SAFE_INTEGER);
      expect(ledger.balance('lo')).toBe(Number.MIN_SAFE_INTEGER);
    });
  });
});
