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
  it('appends the opposite entry and returns it', () => {
    let tick = 0;
    const ledger = createLedger({ clock: () => new Date(Date.UTC(2025, 0, 1, 0, 0, ++tick)) });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
    const result = ledger.reverse('ent_1');
    expect(result).toEqual({
      ok: true,
      value: {
        id: 'ent_2',
        sequence: 2,
        account: 'a',
        direction: 'debit',
        amount: 100,
        description: 'reversal of ent_1',
        postedAt: new Date('2025-01-01T00:00:02Z'),
      },
    });
    expect(ledger.entries()).toHaveLength(2);
    expect(ledger.entries()[1]).toBe(result.ok ? result.value : undefined);
    expect(Object.isFrozen(ledger.entries()[1])).toBe(true);
    expect(ledger.balance('a')).toBe(0);
  });

  it('turns a debit into a credit', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'debit', amount: 40, description: 'fee' });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { account: 'a', direction: 'credit', amount: 40 },
    });
    expect(ledger.balance('a')).toBe(0);
  });

  it('leaves the original entry as it is', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
    const original = ledger.entries()[0];
    ledger.reverse('ent_1');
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
  });

  it('posts the reversal at the end of the ledger', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 1, description: '' });
    ledger.append({ account: 'b', direction: 'credit', amount: 2, description: '' });
    ledger.append({ account: 'c', direction: 'credit', amount: 3, description: '' });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { id: 'ent_4', sequence: 4, account: 'a' },
    });
    expect(
      ledger.append({ account: 'a', direction: 'credit', amount: 5, description: '' }),
    ).toMatchObject({ ok: true, value: { id: 'ent_5', sequence: 5 } });
  });

  it('reverses an entry only once', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');
    expect(ledger.reverse('ent_1')).toEqual({
      ok: false,
      error: { code: 'ALREADY_REVERSED', message: expect.any(String) as unknown, entryId: 'ent_1' },
    });
    expect(ledger.entries()).toHaveLength(2);
  });

  it('does not reverse a reversal', () => {
    const ledger = createLedger({ clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    ledger.reverse('ent_1');
    expect(ledger.reverse('ent_2')).toEqual({
      ok: false,
      error: {
        code: 'CANNOT_REVERSE_REVERSAL',
        message: expect.any(String) as unknown,
        entryId: 'ent_2',
      },
    });
    expect(ledger.entries()).toHaveLength(2);
  });

  it('reports an entry it does not have', () => {
    const ledger = createLedger({ clock });
    expect(ledger.reverse('ent_1')).toEqual({
      ok: false,
      error: { code: 'ENTRY_NOT_FOUND', message: expect.any(String) as unknown, entryId: 'ent_1' },
    });
    ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
    expect(ledger.reverse('ent_99')).toMatchObject({
      ok: false,
      error: { code: 'ENTRY_NOT_FOUND', entryId: 'ent_99' },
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
      value: { id: 'ent_3', description: 'reversal of ent_2' },
    });
    expect(ledger.reverse('ent_1')).toMatchObject({
      ok: true,
      value: { id: 'ent_4', description: 'reversal of ent_1' },
    });
  });
});
