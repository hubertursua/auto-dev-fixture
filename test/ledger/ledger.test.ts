import { describe, expect, it } from 'vitest';
import { OPENING_BALANCE_DESCRIPTION, createLedger } from '../../src/ledger/ledger.js';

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
    it('posts each opening balance as an entry', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
      expect(ledger.entries()).toEqual([
        {
          id: 'ent_1',
          sequence: 1,
          account: 'a',
          direction: 'credit',
          amount: 1_000,
          description: OPENING_BALANCE_DESCRIPTION,
          postedAt,
        },
        {
          id: 'ent_2',
          sequence: 2,
          account: 'b',
          direction: 'debit',
          amount: 250,
          description: OPENING_BALANCE_DESCRIPTION,
          postedAt,
        },
      ]);
      expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
    });

    it('starts each account from its opening balance', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
      expect(ledger.balance('a')).toBe(1_000);
      expect(ledger.balance('b')).toBe(-250);
      expect(ledger.balance('c')).toBe(0);
    });

    it('moves the balance from the opening figure with later entries', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
      const next = ledger.append({
        account: 'a',
        direction: 'debit',
        amount: 1_200,
        description: '',
      });
      ledger.append({ account: 'b', direction: 'credit', amount: 100, description: '' });
      ledger.append({ account: 'c', direction: 'credit', amount: 5, description: '' });
      expect(next).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
      expect(ledger.balance('a')).toBe(-200);
      expect(ledger.balance('b')).toBe(-150);
      expect(ledger.balance('c')).toBe(5);
      expect(ledger.entries('a').map((e) => e.description)).toEqual([
        OPENING_BALANCE_DESCRIPTION,
        '',
      ]);
    });

    it('posts nothing for a zero opening balance', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0, c: 7 } });
      expect(ledger.entries().map((e) => e.account)).toEqual(['c']);
      expect(ledger.balance('a')).toBe(0);
      expect(ledger.balance('b')).toBe(0);
    });

    it('ignores changes to the options object after creation', () => {
      const openingBalances: Record<string, number> = { a: 100 };
      const ledger = createLedger({ clock, openingBalances });
      openingBalances.a = 999;
      openingBalances.b = 50;
      expect(ledger.balance('a')).toBe(100);
      expect(ledger.entries()).toHaveLength(1);
    });

    it('does not treat inherited object properties as accounts', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1 } });
      expect(ledger.entries().map((e) => e.account)).toEqual(['a']);
    });

    it.each([
      ['a fraction', 10.5],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
      ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1],
      ['a string', '100' as unknown as number],
    ])('throws when an opening balance is %s', (_label, balance) => {
      expect(() => createLedger({ clock, openingBalances: { a: 10, b: balance } })).toThrow(
        /opening balance for account b must be a safe integer/,
      );
    });
  });
});
