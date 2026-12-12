import { describe, expect, it } from 'vitest';
import { balanceOf, balancesByAccount } from '../../src/ledger/balance.js';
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
});

describe('ledger opening balances', () => {
  it('posts a positive opening balance as a credit that later entries move', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000 } });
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
    ]);
    expect(ledger.balance('a')).toBe(1_000);

    const credit = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 200,
      description: '',
    });
    ledger.append({ account: 'a', direction: 'debit', amount: 50, description: '' });
    expect(credit).toMatchObject({ ok: true, value: { id: 'ent_2', sequence: 2 } });
    expect(ledger.balance('a')).toBe(1_150);
    expect(balanceOf(ledger.entries(), 'a')).toBe(1_150);
  });

  it('posts a negative opening balance as a debit', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 700, b: -300 } });
    expect(ledger.entries('b')).toEqual([
      {
        id: 'ent_2',
        sequence: 2,
        account: 'b',
        direction: 'debit',
        amount: 300,
        description: OPENING_BALANCE_DESCRIPTION,
        postedAt,
      },
    ]);
    expect(ledger.balance('b')).toBe(-300);

    ledger.append({ account: 'b', direction: 'credit', amount: 500, description: '' });
    expect(ledger.balance('b')).toBe(200);
    expect(balancesByAccount(ledger.entries())).toEqual(
      new Map([
        ['a', 700],
        ['b', 200],
      ]),
    );
  });

  it('posts nothing for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: 5 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['b']);
    expect(ledger.balance('a')).toBe(0);
  });

  it('posts integer-like account names first, in ascending order', () => {
    const ledger = createLedger({ clock, openingBalances: { acct: 5, '20': 1, '3': 2 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['3', '20', 'acct']);
  });

  it('accepts the largest safe balances', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { a: Number.MAX_SAFE_INTEGER, b: Number.MIN_SAFE_INTEGER },
    });
    expect(ledger.balance('a')).toBe(Number.MAX_SAFE_INTEGER);
    expect(ledger.balance('b')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('starts other accounts at 0, including names of built-in object properties', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 100 } });
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
    expect(ledger.balance('constructor')).toBe(0);
    expect(ledger.entries()).toHaveLength(1);
  });

  it('reads the opening balances once, when the ledger is created', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 999;
    openingBalances.b = 1;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.entries()).toHaveLength(1);
  });

  it.each([
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    2 ** 53,
    -(2 ** 53),
  ])('throws for an opening balance of %s', (value) => {
    expect(() => createLedger({ clock, openingBalances: { good: 100, bad: value } })).toThrow(
      `opening balance for account bad must be a safe integer number of minor units, got ${String(value)}`,
    );
  });

  it('throws for an opening balance that is not a number', () => {
    const openingBalances = { a: '100' } as unknown as Record<string, number>;
    expect(() => createLedger({ clock, openingBalances })).toThrow(
      'opening balance for account a must be a safe integer',
    );
  });
});
