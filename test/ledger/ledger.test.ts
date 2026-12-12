import { describe, expect, it } from 'vitest';
import { balanceOf, balancesByAccount, netTotal } from '../../src/ledger/balance.js';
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
  it('posts a positive opening balance as a credit before any other entry', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000 } });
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
    ]);
    expect(ledger.balance('a')).toBe(1_000);

    ledger.append({ account: 'a', direction: 'credit', amount: 200, description: 'top up' });
    const fee = ledger.append({ account: 'a', direction: 'debit', amount: 50, description: 'fee' });
    expect(fee).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.balance('a')).toBe(1_150);
  });

  it('posts a negative opening balance as a debit of its absolute value', () => {
    const ledger = createLedger({ clock, openingBalances: { 'acct-42': -300 } });
    expect(ledger.entries()).toMatchObject([
      { account: 'acct-42', direction: 'debit', amount: 300, description: 'opening balance' },
    ]);
    expect(ledger.balance('acct-42')).toBe(-300);
    ledger.append({ account: 'acct-42', direction: 'credit', amount: 100, description: '' });
    expect(ledger.balance('acct-42')).toBe(-200);
  });

  it('posts nothing for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: 5 } });
    expect(ledger.entries()).toMatchObject([{ id: 'ent_1', account: 'b', amount: 5 }]);
    expect(ledger.balance('a')).toBe(0);
  });

  it('shows opening balances to the balance helpers', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 100, b: -40, c: 7 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 30, description: '' });
    const entries = ledger.entries();
    expect(entries.map((e) => e.account)).toEqual(['a', 'b', 'c', 'a']);
    expect(balancesByAccount(entries)).toEqual(
      new Map([
        ['a', 70],
        ['b', -40],
        ['c', 7],
      ]),
    );
    expect(balanceOf(entries, 'b')).toBe(-40);
    expect(netTotal(entries)).toBe(37);
  });

  it('starts unlisted accounts at 0, including names of built-in properties', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 10 } });
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
    expect(ledger.entries('toString')).toHaveLength(0);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53), '100'])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() =>
        createLedger({
          clock,
          openingBalances: { ok: 1, bad: balance as number },
        }),
      ).toThrow(
        `opening balance for bad must be an integer number of minor units, got ${String(balance)}`,
      );
    },
  );

  it('accepts the largest safe integers', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { hi: Number.MAX_SAFE_INTEGER, lo: Number.MIN_SAFE_INTEGER },
    });
    expect(ledger.balance('hi')).toBe(Number.MAX_SAFE_INTEGER);
    expect(ledger.balance('lo')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('is not affected by later changes to the caller object', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 999;
    openingBalances.b = 5;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.entries()).toHaveLength(1);
  });
});
