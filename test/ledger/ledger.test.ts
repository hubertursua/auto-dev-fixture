import { describe, expect, it } from 'vitest';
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

describe('ledger reversal', () => {
  it('appends an opposite entry for the same account and amount', () => {
    let tick = 0;
    const ledger = createLedger({ clock: () => new Date(Date.UTC(2025, 2, 1, 12, 0, tick++)) });
    const original = ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 100,
      description: 'top up',
    });
    ledger.append({ account: 'b', direction: 'debit', amount: 7, description: 'other' });

    const result = ledger.reverse('ent_1');

    expect(result).toEqual({
      ok: true,
      value: {
        id: 'ent_3',
        sequence: 3,
        account: 'a',
        direction: 'debit',
        amount: 100,
        description: 'reversal of ent_1',
        postedAt: new Date('2025-03-01T12:00:02Z'),
      },
    });
    expect(Object.isFrozen(result.ok && result.value)).toBe(true);
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.entries()).toHaveLength(3);
    expect(ledger.entries()[0]).toEqual(original.ok && original.value);
  });

  it('reverses a debit with a credit', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'debit', amount: 40, description: 'fee' });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { direction: 'credit', amount: 40 },
    });
    expect(ledger.balance('a')).toBe(0);
  });

  it('rejects reversing an entry twice without appending', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');

    const result = ledger.reverse('ent_1');

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'ALREADY_REVERSED', entryId: 'ent_1' },
    });
    expect(!result.ok && result.error.message).toContain('ent_1');
    expect(ledger.entries()).toHaveLength(2);
  });

  it('rejects reversing a reversal without appending', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');

    const result = ledger.reverse('ent_2');

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'CANNOT_REVERSE_REVERSAL', entryId: 'ent_2' },
    });
    expect(!result.ok && result.error.message).toContain('ent_2');
    expect(ledger.entries()).toHaveLength(2);
  });

  it('rejects an unknown entry id without appending', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });

    const result = ledger.reverse('ent_99');

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'ENTRY_NOT_FOUND', entryId: 'ent_99' },
    });
    expect(!result.ok && result.error.message).toContain('ent_99');
    expect(ledger.entries()).toHaveLength(1);
  });

  it('treats an appended entry as reversible even if its description looks like a reversal', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.append({
      account: 'a',
      direction: 'debit',
      amount: 100,
      description: 'reversal of ent_1',
    });

    expect(ledger.reverse('ent_2')).toMatchObject({ ok: true, value: { direction: 'credit' } });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { description: 'reversal of ent_1' },
    });
  });
});
