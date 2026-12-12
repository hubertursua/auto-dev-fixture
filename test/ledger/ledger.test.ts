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

describe('ledger reverse', () => {
  function ticking() {
    let minute = 0;
    return () => new Date(Date.UTC(2025, 2, 1, 12, minute++));
  }

  it('appends an entry that cancels a credit out', () => {
    const ledger = createLedger({ clock: ticking() });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
    ledger.append({ account: 'b', direction: 'debit', amount: 5, description: 'fee' });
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
        postedAt: new Date('2025-03-01T12:02:00Z'),
      },
    });
    expect(ledger.entries().map((e) => e.id)).toEqual(['ent_1', 'ent_2', 'ent_3']);
    expect(ledger.balance('a')).toBe(0);
    expect(ledger.balance('b')).toBe(-5);
  });

  it('reverses a debit with a credit', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'debit', amount: 40, description: 'fee' });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { account: 'a', direction: 'credit', amount: 40, description: 'reversal of ent_1' },
    });
    expect(ledger.balance('a')).toBe(0);
  });

  it('leaves the original entry as it was', () => {
    const ledger = createLedger({ clock: ticking() });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
    const before = ledger.entries()[0];
    const result = ledger.reverse('ent_1');
    expect(ledger.entries()[0]).toBe(before);
    expect(ledger.entries()[0]).toEqual({
      id: 'ent_1',
      sequence: 1,
      account: 'a',
      direction: 'credit',
      amount: 100,
      description: 'top up',
      postedAt: new Date('2025-03-01T12:00:00Z'),
    });
    expect(result.ok && Object.isFrozen(result.value)).toBe(true);
  });

  it('refuses to reverse an entry twice', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');
    expect(ledger.reverse('ent_1')).toEqual({
      ok: false,
      error: {
        code: 'ALREADY_REVERSED',
        message: 'entry ent_1 has already been reversed',
        entryId: 'ent_1',
      },
    });
    expect(ledger.entries()).toHaveLength(2);
  });

  it('refuses to reverse a reversal', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');
    expect(ledger.reverse('ent_2')).toEqual({
      ok: false,
      error: {
        code: 'CANNOT_REVERSE_REVERSAL',
        message: 'entry ent_2 is a reversal and cannot be reversed',
        entryId: 'ent_2',
      },
    });
    expect(ledger.entries()).toHaveLength(2);
  });

  it('reports an entry the ledger does not have', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    expect(ledger.reverse('ent_9')).toEqual({
      ok: false,
      error: { code: 'ENTRY_NOT_FOUND', message: 'entry ent_9 does not exist', entryId: 'ent_9' },
    });
    expect(ledger.entries()).toHaveLength(1);
  });

  it('does not use up an id when reversing fails', () => {
    const ledger = createLedger({ clock });
    ledger.reverse('ent_1');
    const first = ledger.append({ account: 'a', direction: 'credit', amount: 1, description: '' });
    expect(first).toMatchObject({ ok: true, value: { id: 'ent_1', sequence: 1 } });
  });

  it('treats only entries made by reverse as reversals', () => {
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
      value: { id: 'ent_3', description: 'reversal of ent_2' },
    });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { id: 'ent_4', description: 'reversal of ent_1' },
    });
  });
});
