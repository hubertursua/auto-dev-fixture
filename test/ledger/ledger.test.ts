import { describe, expect, it } from 'vitest';
import { balanceOf, balancesByAccount, netTotal } from '../../src/ledger/balance.js';
import { createLedger, OPENING_BALANCE_DESCRIPTION } from '../../src/ledger/ledger.js';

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
  it('posts each opening balance as an entry, credit if positive and debit if negative', () => {
    const ledger = createLedger({ clock, openingBalances: { acme: 1_000, bob: -300 } });
    expect(ledger.entries()).toEqual([
      {
        id: 'ent_1',
        sequence: 1,
        account: 'acme',
        direction: 'credit',
        amount: 1_000,
        description: OPENING_BALANCE_DESCRIPTION,
        postedAt,
      },
      {
        id: 'ent_2',
        sequence: 2,
        account: 'bob',
        direction: 'debit',
        amount: 300,
        description: OPENING_BALANCE_DESCRIPTION,
        postedAt,
      },
    ]);
    expect(OPENING_BALANCE_DESCRIPTION).toBe('Opening balance');
    expect(Object.isFrozen(ledger.entries()[0])).toBe(true);
  });

  it('posts integer-like account ids first, as Object.entries orders them', () => {
    const ledger = createLedger({ clock, openingBalances: { acme: 1, '200': 2, '100': 3 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['100', '200', 'acme']);
  });

  it('starts balances from the opening figure and lets later entries move them', () => {
    const ledger = createLedger({ clock, openingBalances: { acme: 1_000, bob: -300 } });
    expect(ledger.balance('acme')).toBe(1_000);
    expect(ledger.balance('bob')).toBe(-300);

    ledger.append({ account: 'acme', direction: 'credit', amount: 250, description: '' });
    const debit = ledger.append({
      account: 'acme',
      direction: 'debit',
      amount: 400,
      description: '',
    });
    ledger.append({ account: 'bob', direction: 'credit', amount: 500, description: '' });

    expect(debit).toMatchObject({ ok: true, value: { id: 'ent_4', sequence: 4 } });
    expect(ledger.balance('acme')).toBe(850);
    expect(ledger.balance('bob')).toBe(200);
  });

  it('is reflected by the balance helpers over entries()', () => {
    const ledger = createLedger({ clock, openingBalances: { acme: 1_000, bob: -300 } });
    ledger.append({ account: 'acme', direction: 'debit', amount: 100, description: '' });
    const entries = ledger.entries();
    expect(balanceOf(entries, 'acme')).toBe(900);
    expect(balancesByAccount(entries)).toEqual(
      new Map([
        ['acme', 900],
        ['bob', -300],
      ]),
    );
    expect(netTotal(entries)).toBe(600);
    expect(ledger.entries('bob')).toHaveLength(1);
  });

  it.each([0, -0])('posts no entry for an opening balance of %s', (zero) => {
    const ledger = createLedger({ clock, openingBalances: { acme: zero, bob: 5 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['bob']);
    expect(ledger.balance('acme')).toBe(0);
  });

  it.each(['toString', 'constructor', 'hasOwnProperty'])(
    'gives 0 for unlisted account %s',
    (account) => {
      const ledger = createLedger({ clock, openingBalances: { acme: 1_000 } });
      expect(ledger.balance(account)).toBe(0);
      expect(ledger.balance('zed')).toBe(0);
    },
  );

  it('uses the balances given at creation', () => {
    const openingBalances: Record<string, number> = { acme: 1_000 };
    const ledger = createLedger({ clock, openingBalances });
    openingBalances.acme = 5;
    openingBalances.bob = 7;
    expect(ledger.balance('acme')).toBe(1_000);
    expect(ledger.entries()).toHaveLength(1);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, -(2 ** 53), 2 ** 53, '100'])(
    'throws for an opening balance of %s',
    (balance) => {
      const openingBalances = { acme: 10, bad: balance as number };
      expect(() => createLedger({ clock, openingBalances })).toThrow(
        `opening balance for account bad must be a safe integer, got ${String(balance)}`,
      );
    },
  );
});
