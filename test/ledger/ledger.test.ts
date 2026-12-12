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
    expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
  });

  it('posts a negative opening balance as a debit entry', () => {
    const ledger = createLedger({ clock, openingBalances: { a: -300 } });
    expect(ledger.entries()).toMatchObject([{ account: 'a', direction: 'debit', amount: 300 }]);
    expect(ledger.balance('a')).toBe(-300);
  });

  it('moves the balance on from the opening figure', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -300 } });
    const credit = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 200,
      description: '',
    });
    ledger.append({ account: 'a', direction: 'debit', amount: 50, description: '' });
    ledger.append({ account: 'b', direction: 'credit', amount: 100, description: '' });
    expect(credit).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.balance('a')).toBe(1_150);
    expect(ledger.balance('b')).toBe(-200);
  });

  it('shows opening balances to the balance helpers', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 500, b: -40 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 100, description: '' });
    expect(balanceOf(ledger.entries(), 'a')).toBe(400);
    expect(balancesByAccount(ledger.entries())).toEqual(
      new Map([
        ['a', 400],
        ['b', -40],
      ]),
    );
    expect(netTotal(ledger.entries())).toBe(360);
  });

  it('posts opening entries in key order before any other entry', () => {
    const ledger = createLedger({ clock, openingBalances: { x: 1, y: -2, z: 3 } });
    expect(ledger.entries().map((e) => [e.id, e.account])).toEqual([
      ['ent_1', 'x'],
      ['ent_2', 'y'],
      ['ent_3', 'z'],
    ]);
  });

  it('posts integer-like account ids first, in ascending order', () => {
    const ledger = createLedger({ clock, openingBalances: { cash: 1, '2002': 5, '1001': 7 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['1001', '2002', 'cash']);
  });

  it('posts nothing for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0, c: 7 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['c']);
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.balance('b')).toBe(0);
  });

  it('starts accounts without an opening balance at 0', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 10 } });
    expect(ledger.balance('other')).toBe(0);
    expect(ledger.entries('other')).toHaveLength(0);
  });

  it('only uses the object’s own keys', () => {
    const ledger = createLedger({ clock, openingBalances: { constructor: 5 } });
    expect(ledger.balance('constructor')).toBe(5);
    expect(ledger.balance('toString')).toBe(0);
    expect(ledger.entries()).toHaveLength(1);

    const inherited = Object.create({ inherited: 9 }) as Record<string, number>;
    expect(createLedger({ clock, openingBalances: inherited }).entries()).toHaveLength(0);
  });

  it('is not affected by later changes to the options object', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 999;
    openingBalances.b = 1;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.balance('b')).toBe(0);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53), '100'])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() =>
        createLedger({ clock, openingBalances: { 'acct-1': balance as number } }),
      ).toThrow(`opening balance for acct-1 must be a safe integer, got ${String(balance)}`);
    },
  );

  it('throws even when the bad opening balance comes after good ones', () => {
    expect(() => createLedger({ clock, openingBalances: { a: 100, b: 1.5 } })).toThrow(
      'opening balance for b must be a safe integer',
    );
  });
});
