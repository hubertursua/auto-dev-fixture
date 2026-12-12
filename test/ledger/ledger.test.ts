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
});

describe('ledger opening balances', () => {
  it('posts each opening balance as an entry, credit if positive and debit if negative', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { 'acct-1': 5_000, 'acct-2': -1_200 },
    });
    expect(ledger.entries()).toEqual([
      {
        id: 'ent_1',
        sequence: 1,
        account: 'acct-1',
        direction: 'credit',
        amount: 5_000,
        description: 'opening balance',
        postedAt,
      },
      {
        id: 'ent_2',
        sequence: 2,
        account: 'acct-2',
        direction: 'debit',
        amount: 1_200,
        description: 'opening balance',
        postedAt,
      },
    ]);
    expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
    expect(ledger.balance('acct-1')).toBe(5_000);
    expect(ledger.balance('acct-2')).toBe(-1_200);
    expect(ledger.balance('other')).toBe(0);
  });

  it('moves balances from the opening figure and numbers later entries after it', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { 'acct-1': 5_000, 'acct-2': -1_200 },
    });
    ledger.append({ account: 'acct-1', direction: 'debit', amount: 1_200, description: '' });
    const credit = ledger.append({
      account: 'acct-1',
      direction: 'credit',
      amount: 300,
      description: '',
    });
    ledger.append({ account: 'acct-2', direction: 'credit', amount: 200, description: '' });
    expect(credit).toMatchObject({ ok: true, value: { id: 'ent_4', sequence: 4 } });
    expect(ledger.balance('acct-1')).toBe(4_100);
    expect(ledger.balance('acct-2')).toBe(-1_000);
    expect(ledger.entries('acct-1').map((e) => e.description)).toEqual(['opening balance', '', '']);
  });

  it('posts no entry for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { zero: 0, a: 10 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['a']);
    expect(ledger.balance('zero')).toBe(0);
    const next = ledger.append({
      account: 'zero',
      direction: 'credit',
      amount: 5,
      description: '',
    });
    expect(next).toMatchObject({ ok: true, value: { sequence: 2 } });
    expect(ledger.balance('zero')).toBe(5);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, -(2 ** 53), 2 ** 53])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() => createLedger({ clock, openingBalances: { good: 100, bad: balance } })).toThrow(
        /opening balance for bad must be a safe integer/,
      );
    },
  );

  it('is unaffected by later changes to the caller object', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 999;
    openingBalances.b = 1;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.entries()).toHaveLength(1);
  });

  it('reads only the object own accounts, not inherited keys', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 100 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['a']);
    expect(ledger.balance('toString')).toBe(0);
  });

  it('starts empty without opening balances', () => {
    expect(createLedger({ clock }).entries()).toHaveLength(0);
    expect(createLedger({ clock, openingBalances: {} }).entries()).toHaveLength(0);
  });
});
