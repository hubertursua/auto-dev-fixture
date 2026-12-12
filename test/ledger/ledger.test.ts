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
  it('starts each account from its opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
    expect(ledger.balance('a')).toBe(1_000);
    expect(ledger.balance('b')).toBe(-250);
    expect(ledger.balance('c')).toBe(0);
  });

  it('moves the balance from the opening figure as entries are posted', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
    ledger.append({ account: 'a', direction: 'credit', amount: 200, description: '' });
    ledger.append({ account: 'a', direction: 'debit', amount: 500, description: '' });
    ledger.append({ account: 'b', direction: 'credit', amount: 100, description: '' });
    expect(ledger.balance('a')).toBe(700);
    expect(ledger.balance('b')).toBe(-150);
  });

  it('posts opening balances as entries ahead of later postings', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
    const next = ledger.append({ account: 'a', direction: 'debit', amount: 5, description: 'fee' });
    expect(ledger.entries()).toEqual([
      {
        id: 'ent_1',
        sequence: 1,
        account: 'a',
        direction: 'credit',
        amount: 1_000,
        description: 'Opening balance',
        postedAt,
      },
      {
        id: 'ent_2',
        sequence: 2,
        account: 'b',
        direction: 'debit',
        amount: 250,
        description: 'Opening balance',
        postedAt,
      },
      {
        id: 'ent_3',
        sequence: 3,
        account: 'a',
        direction: 'debit',
        amount: 5,
        description: 'fee',
        postedAt,
      },
    ]);
    expect(next).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.entries('b')).toHaveLength(1);
  });

  it('posts opening entries in the order JavaScript lists the keys', () => {
    const ledger = createLedger({ clock, openingBalances: { zeta: 1, '1001': 2, alpha: 3 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['1001', 'zeta', 'alpha']);
  });

  it('accepts a zero opening balance without posting an entry', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: 10 } });
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.entries('a')).toHaveLength(0);
    expect(ledger.entries()).toHaveLength(1);
  });

  it('accepts the largest safe integers in either direction', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { a: Number.MAX_SAFE_INTEGER, b: Number.MIN_SAFE_INTEGER },
    });
    expect(ledger.balance('a')).toBe(Number.MAX_SAFE_INTEGER);
    expect(ledger.balance('b')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it.each([
    ['a fraction', 1.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['an unsafe integer', 2 ** 53],
    ['a string', '100' as unknown as number],
  ])('throws for %s', (_label, value) => {
    expect(() => createLedger({ clock, openingBalances: { good: 10, 'acct-7': value } })).toThrow(
      `opening balance for account acct-7 must be a safe integer number of minor units, got ${String(value)}`,
    );
  });

  it('does not take balances from inherited object properties', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 10 } });
    expect(ledger.balance('constructor')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
    expect(ledger.balance('__proto__')).toBe(0);
    expect(ledger.entries()).toHaveLength(1);

    const listed = createLedger({ clock, openingBalances: { constructor: 40 } });
    expect(listed.balance('constructor')).toBe(40);
  });

  it('is not affected by later changes to the object passed in', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 999;
    openingBalances.b = 5;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.entries()).toHaveLength(1);
  });
});
