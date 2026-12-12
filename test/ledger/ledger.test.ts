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
  it('posts a positive opening balance as a credit that later entries move from', () => {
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
    expect(ledger.balance('a')).toBe(1_000);

    const credit = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 200,
      description: '',
    });
    expect(credit).toMatchObject({ ok: true, value: { id: 'ent_2', sequence: 2 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 50, description: '' });
    expect(ledger.balance('a')).toBe(1_150);
  });

  it('posts a negative opening balance as a debit', () => {
    const ledger = createLedger({ clock, openingBalances: { a: -300 } });
    expect(ledger.entries()).toMatchObject([
      { account: 'a', direction: 'debit', amount: 300, description: 'Opening balance' },
    ]);
    expect(ledger.balance('a')).toBe(-300);
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    expect(ledger.balance('a')).toBe(-200);
  });

  it('posts nothing for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0 } });
    expect(ledger.entries()).toHaveLength(0);
    expect(ledger.balance('a')).toBe(0);
    const first = ledger.append({ account: 'a', direction: 'credit', amount: 1, description: '' });
    expect(first).toMatchObject({ ok: true, value: { id: 'ent_1', sequence: 1 } });
  });

  it('includes opening balances in the balance helpers', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 500, b: -40 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 100, description: '' });
    const entries = ledger.entries();
    expect(balanceOf(entries, 'a')).toBe(400);
    expect(balancesByAccount(entries)).toEqual(
      new Map([
        ['a', 400],
        ['b', -40],
      ]),
    );
    expect(netTotal(entries)).toBe(360);
  });

  it('leaves accounts without an opening balance at 0', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 700 } });
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.entries('b')).toHaveLength(0);
  });

  it('posts opening balances in key order', () => {
    const ledger = createLedger({ clock, openingBalances: { b: 1, a: 2, '20': 3, '100': 4 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['20', '100', 'b', 'a']);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, -(2 ** 53), '100'])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() =>
        createLedger({ clock, openingBalances: { a: 10, b: balance as number } }),
      ).toThrow('opening balance for account b must be a safe integer');
    },
  );
});
