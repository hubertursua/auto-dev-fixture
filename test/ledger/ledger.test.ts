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

  it('reads entry fields through getters', () => {
    class Input {
      get account() {
        return 'a';
      }
      get direction() {
        return 'credit' as const;
      }
      get amount() {
        return 25;
      }
      get description() {
        return 'via getters';
      }
    }
    const ledger = createLedger({ clock });
    expect(ledger.append(new Input())).toMatchObject({
      ok: true,
      value: { account: 'a', direction: 'credit', amount: 25, description: 'via getters' },
    });
    expect(ledger.balance('a')).toBe(25);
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
  it('posts each opening balance as a credit or debit entry', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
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
    ]);
    expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
  });

  it('starts each balance from its opening figure and moves it with later entries', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
    expect(ledger.balance('a')).toBe(1_000);
    expect(ledger.balance('b')).toBe(-250);

    const debit = ledger.append({ account: 'a', direction: 'debit', amount: 300, description: '' });
    ledger.append({ account: 'b', direction: 'credit', amount: 100, description: '' });
    expect(debit).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.balance('a')).toBe(700);
    expect(ledger.balance('b')).toBe(-150);
  });

  it('posts no entry for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: -0 } });
    expect(ledger.entries()).toHaveLength(0);
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.balance('b')).toBe(0);
  });

  it('starts accounts without an opening balance at 0', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 500, valueOf: 7 } });
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
    expect(ledger.balance('constructor')).toBe(0);
    expect(ledger.balance('valueOf')).toBe(7);
  });

  it('includes opening balances in the balance helpers', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000, b: -250 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 300, description: '' });
    const entries = ledger.entries();
    expect(balanceOf(entries, 'a')).toBe(700);
    expect(balancesByAccount(entries)).toEqual(
      new Map([
        ['a', 700],
        ['b', -250],
      ]),
    );
    expect(netTotal(ledger.entries('b'))).toBe(-250);
    expect(netTotal(entries)).toBe(450);
  });

  it('accepts the largest safe integers', () => {
    const ledger = createLedger({
      clock,
      openingBalances: { max: Number.MAX_SAFE_INTEGER, min: Number.MIN_SAFE_INTEGER },
    });
    expect(ledger.balance('max')).toBe(Number.MAX_SAFE_INTEGER);
    expect(ledger.balance('min')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it.each([1.5, Number.NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53), '100' as unknown as number])(
    'throws for an opening balance of %s',
    (balance) => {
      expect(() => createLedger({ clock, openingBalances: { a: 10, b: balance } })).toThrow(
        `opening balance for account b must be a safe integer, got ${String(balance)}`,
      );
    },
  );

  it('reads the opening balances once, at creation', () => {
    const openingBalances: Record<string, number> = { a: 100 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.a = 900;
    openingBalances.b = 50;
    expect(ledger.balance('a')).toBe(100);
    expect(ledger.balance('b')).toBe(0);
    expect(ledger.entries()).toHaveLength(1);
  });
});
