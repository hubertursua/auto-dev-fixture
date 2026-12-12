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
    it('posts each opening balance as an entry, debiting negative ones', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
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
          amount: 250,
          description: 'opening balance',
          postedAt,
        },
      ]);
      expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
      expect(ledger.balance('a')).toBe(1_000);
      expect(ledger.balance('b')).toBe(-250);
    });

    it('moves balances on from the opening figure', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 1_000 } });
      const debit = ledger.append({
        account: 'a',
        direction: 'debit',
        amount: 300,
        description: 'fee',
      });
      expect(debit).toMatchObject({ ok: true, value: { id: 'ent_2', sequence: 2 } });
      expect(ledger.balance('a')).toBe(700);
      expect(ledger.entries('a').map((e) => e.description)).toEqual(['opening balance', 'fee']);
      expect(ledger.balance('c')).toBe(0);
    });

    it('posts no entry for a zero opening balance', () => {
      const ledger = createLedger({ clock, openingBalances: { a: 0, b: 5 } });
      expect(ledger.entries().map((e) => e.account)).toEqual(['b']);
      expect(ledger.entries()[0]?.sequence).toBe(1);
      expect(ledger.balance('a')).toBe(0);
    });

    it('ignores inherited keys', () => {
      const openingBalances = Object.create({ inherited: 10 }) as Record<string, number>;
      openingBalances.own = 20;
      const ledger = createLedger({ clock, openingBalances });
      expect(ledger.entries().map((e) => e.account)).toEqual(['own']);
      expect(ledger.balance('inherited')).toBe(0);
    });

    it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53)])(
      'throws for an opening balance of %s',
      (balance) => {
        expect(() => createLedger({ clock, openingBalances: { a: 10, b: balance } })).toThrow(
          /opening balance for b must be a safe integer/,
        );
      },
    );

    it('behaves as before without opening balances', () => {
      expect(createLedger({ clock, openingBalances: {} }).entries()).toHaveLength(0);
      expect(createLedger({ clock }).entries()).toHaveLength(0);
    });
  });
});
