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
    it('posts each opening balance as an entry, credit if positive and debit if negative', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -300 } });
      expect(ledger.entries()).toEqual([
        {
          id: 'ent_1',
          sequence: 1,
          account: 'a',
          direction: 'credit',
          amount: 1_000,
          description: 'opening balance',
          postedAt,
        },
        {
          id: 'ent_2',
          sequence: 2,
          account: 'b',
          direction: 'debit',
          amount: 300,
          description: 'opening balance',
          postedAt,
        },
      ]);
      expect(ledger.balance('a')).toBe(1_000);
      expect(ledger.balance('b')).toBe(-300);
    });

    it('moves the balance on from the opening figure with later entries', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -300 } });
      ledger.append({ account: 'a', direction: 'credit', amount: 200, description: '' });
      ledger.append({ account: 'a', direction: 'debit', amount: 50, description: '' });
      const next = ledger.append({
        account: 'b',
        direction: 'credit',
        amount: 100,
        description: '',
      });
      expect(next).toMatchObject({ ok: true, value: { id: 'ent_5', sequence: 5 } });
      expect(ledger.balance('a')).toBe(1_150);
      expect(ledger.balance('b')).toBe(-200);
    });

    it('posts nothing for a zero opening balance', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0 } });
      expect(ledger.entries()).toHaveLength(0);
      expect(ledger.balance('a')).toBe(0);
    });

    it('starts accounts without an opening balance at 0', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 500 } });
      expect(ledger.balance('other')).toBe(0);
      expect(ledger.entries('other')).toHaveLength(0);
    });

    it('accepts the largest safe integers', () => {
      const max = Number.MAX_SAFE_INTEGER;
      const ledger = createLedger({ clock, openingBalances: { a: max, b: -max } });
      expect(ledger.balance('a')).toBe(max);
      expect(ledger.balance('b')).toBe(-max);
    });

    it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53), '100'])(
      'throws for an opening balance of %s',
      (balance) => {
        const openingBalances = { good: 100, bad: balance as number };
        expect(() => createLedger({ clock, openingBalances })).toThrow(
          `opening balance for bad must be an integer number of minor units, got ${String(balance)}`,
        );
      },
    );

    it('posts only the accounts the object itself holds, not inherited ones', () => {
      const inherited = { fromPrototype: 900 };
      const openingBalances = Object.create(inherited) as Record<string, number>;
      openingBalances.own = 100;
      const ledger = createLedger({ clock, openingBalances });
      expect(ledger.entries().map((e) => e.account)).toEqual(['own']);
      expect(ledger.balance('fromPrototype')).toBe(0);
    });
  });
});
