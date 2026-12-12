import { describe, expect, it } from 'vitest';
import { balanceOf, balancesByAccount, netTotal } from '../../src/ledger/balance.js';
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
  it('posts a positive opening balance as a credit entry', () => {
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
    expect(OPENING_BALANCE_DESCRIPTION).toBe('Opening balance');
    expect(ledger.balance('a')).toBe(1_000);
  });

  it('posts a negative opening balance as a debit of its absolute value', () => {
    const ledger = createLedger({ clock, openingBalances: { b: -300 } });
    expect(ledger.entries()).toMatchObject([
      { account: 'b', direction: 'debit', amount: 300, description: OPENING_BALANCE_DESCRIPTION },
    ]);
    expect(ledger.balance('b')).toBe(-300);
  });

  it('moves later entries from the opening balance and continues the sequence', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -2_500 } });
    const credit = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 200,
      description: '',
    });
    ledger.append({ account: 'a', direction: 'debit', amount: 50, description: '' });
    ledger.append({ account: 'b', direction: 'credit', amount: 1_000, description: '' });
    expect(credit).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.balance('a')).toBe(1_150);
    expect(ledger.balance('b')).toBe(-1_500);
    expect(ledger.balance('c')).toBe(0);
  });

  it('includes opening balances in the balance helpers', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 700, b: -200 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 100, description: '' });
    const entries = ledger.entries();
    expect(balanceOf(entries, 'a')).toBe(600);
    expect(balancesByAccount(entries)).toEqual(
      new Map([
        ['a', 600],
        ['b', -200],
      ]),
    );
    expect(netTotal(entries)).toBe(400);
  });

  it('posts opening balances in object key order', () => {
    const ledger = createLedger({ clock, openingBalances: { b: 1, '42': 2, a: 3 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['42', 'b', 'a']);
  });

  it('posts no entry for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: 5 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['b']);
    expect(ledger.balance('a')).toBe(0);
  });

  it('accepts the most negative safe integer', () => {
    const ledger = createLedger({ clock, openingBalances: { a: Number.MIN_SAFE_INTEGER } });
    expect(ledger.balance('a')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53)])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() => createLedger({ clock, openingBalances: { ok: 10, bad: balance } })).toThrow(
        `opening balance for bad must be a safe integer number of minor units, got ${String(balance)}`,
      );
    },
  );

  it('posts nothing for inherited property names', () => {
    const openingBalances = Object.create({ inherited: 50 }) as Record<string, number>;
    openingBalances.own = 10;
    const ledger = createLedger({ clock, openingBalances });
    expect(ledger.entries().map((e) => e.account)).toEqual(['own']);
    expect(ledger.balance('inherited')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
  });

  it('ignores later changes to the object passed in', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 999;
    openingBalances.b = 1;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.entries()).toHaveLength(1);
  });
});
