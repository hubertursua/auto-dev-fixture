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

  describe('reverse', () => {
    it('appends an opposite entry for the same account and amount', () => {
      let tick = 0;
      const times = [new Date('2025-03-01T12:00:00Z'), new Date('2025-03-02T09:30:00Z')];
      const ledger = createLedger({ clock: () => times[tick++] ?? postedAt });
      ledger.append({ account: 'a', direction: 'credit', amount: 250, description: 'top up' });
      const result = ledger.reverse('ent_1');
      expect(result).toEqual({
        ok: true,
        value: {
          id: 'ent_2',
          sequence: 2,
          account: 'a',
          direction: 'debit',
          amount: 250,
          description: 'reversal of ent_1',
          postedAt: times[1],
        },
      });
      expect(ledger.entries()).toHaveLength(2);
      expect(ledger.entries()[1]).toBe(result.ok ? result.value : undefined);
      expect(Object.isFrozen(ledger.entries()[1])).toBe(true);
      expect(ledger.balance('a')).toBe(0);
    });

    it('reverses a debit with a credit and leaves the original unchanged', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 500, description: '' });
      ledger.append({ account: 'a', direction: 'debit', amount: 120, description: 'fee' });
      const original = ledger.entries()[1];
      const result = ledger.reverse('ent_2');
      expect(result).toMatchObject({
        ok: true,
        value: { id: 'ent_3', sequence: 3, direction: 'credit', amount: 120 },
      });
      expect(ledger.entries()[1]).toEqual({
        id: 'ent_2',
        sequence: 2,
        account: 'a',
        direction: 'debit',
        amount: 120,
        description: 'fee',
        postedAt,
      });
      expect(ledger.entries()[1]).toBe(original);
      expect(ledger.balance('a')).toBe(500);
    });

    it('continues numbering after a reversal', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 1, description: '' });
      ledger.reverse('ent_1');
      const next = ledger.append({ account: 'b', direction: 'credit', amount: 2, description: '' });
      expect(next).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
    });

    it('fails with ALREADY_REVERSED when reversing an entry twice', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
      expect(ledger.reverse('ent_1').ok).toBe(true);
      const again = ledger.reverse('ent_1');
      expect(again).toEqual({
        ok: false,
        error: {
          code: 'ALREADY_REVERSED',
          message: expect.any(String) as string,
          entryId: 'ent_1',
        },
      });
      expect(ledger.entries()).toHaveLength(2);
    });

    it('fails with CANNOT_REVERSE_REVERSAL when reversing a reversal entry', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
      ledger.reverse('ent_1');
      const result = ledger.reverse('ent_2');
      expect(result).toEqual({
        ok: false,
        error: {
          code: 'CANNOT_REVERSE_REVERSAL',
          message: expect.any(String) as string,
          entryId: 'ent_2',
        },
      });
      expect(ledger.entries()).toHaveLength(2);
    });

    it('lets an appended entry described like a reversal be reversed', () => {
      const ledger = createLedger({ clock });
      ledger.append({
        account: 'a',
        direction: 'credit',
        amount: 10,
        description: 'reversal of ent_99',
      });
      expect(ledger.reverse('ent_1').ok).toBe(true);
    });

    it('fails with ENTRY_NOT_FOUND for an unknown id', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
      const result = ledger.reverse('ent_404');
      expect(result).toEqual({
        ok: false,
        error: {
          code: 'ENTRY_NOT_FOUND',
          message: expect.any(String) as string,
          entryId: 'ent_404',
        },
      });
      expect(ledger.entries()).toHaveLength(1);
    });
  });
});
