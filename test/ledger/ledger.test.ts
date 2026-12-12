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
  it('appends an entry that cancels out a credit, leaving the original as it is', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
    ledger.append({ account: 'b', direction: 'credit', amount: 5, description: 'other' });
    const original = ledger.entries()[0];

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
        postedAt,
      },
    });
    expect(ledger.entries()).toHaveLength(3);
    expect(ledger.entries()[0]).toBe(original);
    expect(ledger.entries()[0]).toEqual({
      id: 'ent_1',
      sequence: 1,
      account: 'a',
      direction: 'credit',
      amount: 100,
      description: 'top up',
      postedAt,
    });
    expect(ledger.balance('a')).toBe(0);
  });

  it('reverses a debit with a credit', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 500, description: '' });
    ledger.append({ account: 'a', direction: 'debit', amount: 120, description: 'fee' });

    const result = ledger.reverse('ent_2');

    expect(result).toMatchObject({
      ok: true,
      value: { id: 'ent_3', direction: 'credit', amount: 120, description: 'reversal of ent_2' },
    });
    expect(ledger.balance('a')).toBe(500);
  });

  it('posts the reversal at the ledger clock time', () => {
    let now = new Date('2025-03-01T12:00:00Z');
    const ledger = createLedger({ clock: () => now });
    ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
    now = new Date('2025-03-02T08:30:00Z');

    const result = ledger.reverse('ent_1');

    expect(result).toMatchObject({ ok: true, value: { postedAt: now } });
  });

  it('fails with ALREADY_REVERSED when an entry is reversed twice, appending nothing', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');

    const result = ledger.reverse('ent_1');

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'ALREADY_REVERSED',
        message: 'entry ent_1 has already been reversed',
        entryId: 'ent_1',
      },
    });
    expect(ledger.entries()).toHaveLength(2);
    expect(ledger.balance('a')).toBe(0);
  });

  it('fails with CANNOT_REVERSE_REVERSAL for a reversal entry, appending nothing', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');

    const result = ledger.reverse('ent_2');

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'CANNOT_REVERSE_REVERSAL',
        message: 'entry ent_2 is a reversal and cannot be reversed',
        entryId: 'ent_2',
      },
    });
    expect(ledger.entries()).toHaveLength(2);
  });

  it('fails with ENTRY_NOT_FOUND for an id the ledger does not have, appending nothing', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });

    const result = ledger.reverse('ent_99');

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'ENTRY_NOT_FOUND',
        message: 'entry ent_99 does not exist',
        entryId: 'ent_99',
      },
    });
    expect(ledger.entries()).toHaveLength(1);
  });

  it('treats an appended entry described as a reversal as an ordinary entry', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.append({
      account: 'a',
      direction: 'debit',
      amount: 100,
      description: 'reversal of ent_1',
    });

    expect(ledger.reverse('ent_2')).toMatchObject({
      ok: true,
      value: { id: 'ent_3', direction: 'credit', description: 'reversal of ent_2' },
    });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { id: 'ent_4', direction: 'debit', description: 'reversal of ent_1' },
    });
  });
});
