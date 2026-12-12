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
        description: 'Opening balance',
        postedAt,
      },
    ]);
    expect(OPENING_BALANCE_DESCRIPTION).toBe('Opening balance');
    expect(ledger.balance('a')).toBe(1_000);
  });

  it('posts a negative opening balance as a debit of its size', () => {
    const ledger = createLedger({ clock, openingBalances: { b: -250 } });
    expect(ledger.entries()).toMatchObject([
      { sequence: 1, account: 'b', direction: 'debit', amount: 250 },
    ]);
    expect(ledger.balance('b')).toBe(-250);
  });

  it('posts no entry for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0, c: 5 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['c']);
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.balance('b')).toBe(0);
  });

  it('posts opening balances first, in order, and later entries move them', () => {
    const ledger = createLedger({ clock, openingBalances: { x: -500, y: 300 } });
    const appended = ledger.append({
      account: 'x',
      direction: 'credit',
      amount: 200,
      description: 'top up',
    });
    ledger.append({ account: 'x', direction: 'debit', amount: 50, description: 'fee' });
    expect(appended).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.entries().map((e) => [e.sequence, e.account, e.description])).toEqual([
      [1, 'x', 'Opening balance'],
      [2, 'y', 'Opening balance'],
      [3, 'x', 'top up'],
      [4, 'x', 'fee'],
    ]);
    expect(ledger.balance('x')).toBe(-350);
    expect(ledger.balance('y')).toBe(300);
  });

  it('posts integer-like accounts first, ascending, as Object.entries orders them', () => {
    const ledger = createLedger({ clock, openingBalances: { x: 1, '200': 5, '100': 7 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['100', '200', 'x']);
  });

  it('includes opening balances in the entries the balance helpers read', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -400 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 100, description: '' });
    expect(ledger.entries('a').map((e) => e.description)).toEqual(['Opening balance', '']);
    expect(balanceOf(ledger.entries(), 'a')).toBe(900);
    expect(balancesByAccount(ledger.entries())).toEqual(
      new Map([
        ['a', 900],
        ['b', -400],
      ]),
    );
    expect(netTotal(ledger.entries())).toBe(500);
  });

  it('starts unlisted accounts at 0, including names on Object.prototype', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 10 } });
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
    expect(ledger.balance('constructor')).toBe(0);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, -(2 ** 53), 2 ** 53, '100'])(
    'throws for an opening balance of %s',
    (value) => {
      expect(() => createLedger({ openingBalances: { 'acct-1': value as number } })).toThrow(
        `opening balance for account acct-1 must be a safe integer, got ${String(value)}`,
      );
    },
  );

  it('accepts the largest safe opening balances', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { hi: Number.MAX_SAFE_INTEGER, lo: Number.MIN_SAFE_INTEGER },
    });
    expect(ledger.balance('hi')).toBe(Number.MAX_SAFE_INTEGER);
    expect(ledger.balance('lo')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('checks every opening balance before posting any', () => {
    let calls = 0;
    const countingClock = () => {
      calls += 1;
      return postedAt;
    };
    expect(() =>
      createLedger({ clock: countingClock, openingBalances: { good: 100, bad: 0.5 } }),
    ).toThrow('opening balance for account bad must be a safe integer, got 0.5');
    expect(calls).toBe(0);
  });
});
