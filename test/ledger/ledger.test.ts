import { describe, expect, it } from 'vitest';
import { balancesByAccount } from '../../src/ledger/balance.js';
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
  it('posts each opening balance as an entry, credits for positive and debits for negative', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -300 } });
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
        amount: 300,
        description: 'Opening balance',
        postedAt,
      },
    ]);
    expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
  });

  it('starts each balance from its opening figure', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -300 } });
    expect(ledger.balance('a')).toBe(1_000);
    expect(ledger.balance('b')).toBe(-300);
    expect(ledger.balance('c')).toBe(0);
    expect(balancesByAccount(ledger.entries())).toEqual(
      new Map([
        ['a', 1_000],
        ['b', -300],
      ]),
    );
  });

  it('moves the balance from the opening figure with later entries', () => {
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

  it('posts no entry for an opening balance of 0', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0 } });
    expect(ledger.entries()).toHaveLength(0);
    expect(ledger.balance('a')).toBe(0);
  });

  it('ignores changes to the opening balances after creation', () => {
    const openingBalances: Record<string, number> = { a: 500 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 9_999;
    openingBalances.b = 1;
    expect(ledger.balance('a')).toBe(500);
    expect(ledger.entries()).toHaveLength(1);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, -(2 ** 53), '100'])(
    'throws for an opening balance of %s',
    (balance) => {
      const openingBalances = { a: 10, migrated: balance as number };
      expect(() => createLedger({ clock, openingBalances })).toThrow(
        /opening balance for account migrated must be a safe integer/,
      );
    },
  );
});
