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
  it('posts a positive opening balance as a credit entry', () => {
    const ledger = createLedger({ clock, openingBalances: { 'acct-42': 12_500 } });
    expect(ledger.balance('acct-42')).toBe(12_500);
    expect(ledger.entries()).toEqual([
      {
        id: 'ent_1',
        sequence: 1,
        account: 'acct-42',
        direction: 'credit',
        amount: 12_500,
        description: 'Opening balance',
        postedAt,
      },
    ]);
  });

  it('posts a negative opening balance as a debit of its absolute value', () => {
    const ledger = createLedger({ clock, openingBalances: { a: -500 } });
    expect(ledger.entries('a')).toMatchObject([
      { direction: 'debit', amount: 500, description: 'Opening balance' },
    ]);
    expect(ledger.balance('a')).toBe(-500);
    ledger.append({ account: 'a', direction: 'credit', amount: 200, description: '' });
    expect(ledger.balance('a')).toBe(-300);
  });

  it('moves the balance from the opening figure with later entries', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: 7 } });
    const credit = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 250,
      description: '',
    });
    ledger.append({ account: 'a', direction: 'debit', amount: 400, description: '' });
    expect(credit).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.balance('a')).toBe(850);
    expect(ledger.balance('b')).toBe(7);
  });

  it('posts no entry for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0, c: 5 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['c']);
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.balance('b')).toBe(0);
  });

  it('starts accounts without an opening balance at 0', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 100 } });
    expect(ledger.balance('b')).toBe(0);
    expect(createLedger({ clock, openingBalances: {} }).entries()).toHaveLength(0);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() => createLedger({ clock, openingBalances: { ok: 10, bad: balance } })).toThrow(
        `opening balance for account bad must be a safe integer, got ${String(balance)}`,
      );
    },
  );

  it('posts openings in object key order', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { zeta: 1, '1001': 2, alpha: 3, '7': 4 },
    });
    expect(ledger.entries().map((e) => e.account)).toEqual(['7', '1001', 'zeta', 'alpha']);
  });

  it('keeps the balance helpers in agreement with the ledger', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -300 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 100, description: '' });
    const entries = ledger.entries();
    expect(balanceOf(entries, 'a')).toBe(ledger.balance('a'));
    expect(balancesByAccount(entries)).toEqual(
      new Map([
        ['a', 900],
        ['b', -300],
      ]),
    );
    expect(netTotal(entries)).toBe(600);
  });
});
