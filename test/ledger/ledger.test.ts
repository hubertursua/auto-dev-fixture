import { describe, expect, it } from 'vitest';
import { balancesByAccount, netTotal } from '../../src/ledger/balance.js';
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
  it('posts a positive opening balance as the first entry, a credit', () => {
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
    expect(OPENING_BALANCE_DESCRIPTION).toBe('opening balance');
    expect(ledger.balance('a')).toBe(1_000);
  });

  it('moves the balance from the opening figure with later entries', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 1_000 } });
    ledger.append({ account: 'a', direction: 'credit', amount: 200, description: 'top up' });
    const fee = ledger.append({ account: 'a', direction: 'debit', amount: 50, description: 'fee' });
    expect(fee).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    expect(ledger.balance('a')).toBe(1_150);
  });

  it('posts a negative opening balance as a debit of its size', () => {
    const ledger = createLedger({ clock, openingBalances: { a: -300 } });
    expect(ledger.entries()).toMatchObject([{ account: 'a', direction: 'debit', amount: 300 }]);
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    expect(ledger.balance('a')).toBe(-200);
  });

  it('posts no entry for a zero opening balance', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 0, b: 5 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['b']);
    expect(ledger.balance('a')).toBe(0);
  });

  it('posts opening balances in key order, before appended entries', () => {
    const ledger = createLedger({ clock, openingBalances: { b: 10, a: -20, c: 30 } });
    ledger.append({ account: 'a', direction: 'credit', amount: 1, description: 'later' });
    expect(ledger.entries().map((e) => [e.sequence, e.account, e.description])).toEqual([
      [1, 'b', OPENING_BALANCE_DESCRIPTION],
      [2, 'a', OPENING_BALANCE_DESCRIPTION],
      [3, 'c', OPENING_BALANCE_DESCRIPTION],
      [4, 'a', 'later'],
    ]);
    expect(ledger.balance('d')).toBe(0);
  });

  it('posts integer-like account keys first, in ascending order', () => {
    const ledger = createLedger({ clock, openingBalances: { cash: 10, '200': 5, '100': 7 } });
    expect(ledger.entries().map((e) => e.account)).toEqual(['100', '200', 'cash']);
  });

  it('includes opening balances in entries(account) and the balance helpers', () => {
    const ledger = createLedger({ clock, openingBalances: { a: 500, b: -200 } });
    ledger.append({ account: 'a', direction: 'debit', amount: 100, description: '' });
    expect(ledger.entries('a').map((e) => e.description)).toEqual([
      OPENING_BALANCE_DESCRIPTION,
      '',
    ]);
    expect(balancesByAccount(ledger.entries())).toEqual(
      new Map([
        ['a', 400],
        ['b', -200],
      ]),
    );
    expect(netTotal(ledger.entries())).toBe(200);
  });

  it('only posts own keys, not inherited ones', () => {
    const inherited = Object.create({ inherited: 100 }) as Record<string, number>;
    inherited.own = 7;
    const ledger = createLedger({ clock, openingBalances: inherited });
    expect(ledger.entries().map((e) => e.account)).toEqual(['own']);
    expect(ledger.balance('inherited')).toBe(0);
    expect(ledger.balance('toString')).toBe(0);
  });

  it('posts nothing without opening balances', () => {
    expect(createLedger({ clock }).entries()).toEqual([]);
    expect(createLedger({ clock, openingBalances: {} }).entries()).toEqual([]);
  });

  it.each([
    [1.5],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY],
    [2 ** 53],
    [-(2 ** 53)],
    ['100' as unknown as number],
  ])('throws for an opening balance of %s', (balance) => {
    expect(() => createLedger({ clock, openingBalances: { ok: 1, acme: balance } })).toThrow(
      `opening balance for account "acme" must be a safe integer, got ${String(balance)}`,
    );
  });

  it('checks every opening balance before posting any', () => {
    let calls = 0;
    const countingClock = () => {
      calls += 1;
      return postedAt;
    };
    expect(() =>
      createLedger({ clock: countingClock, openingBalances: { ok: 1, bad: 0.5 } }),
    ).toThrow('"bad"');
    expect(calls).toBe(0);
  });
});
