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
    it('appends an opposite entry and leaves the original as it is', () => {
      let tick = 0;
      const times = [new Date('2025-03-01T12:00:00Z'), new Date('2025-03-02T09:30:00Z')];
      const ledger = createLedger({ clock: () => times[tick++] ?? postedAt });
      ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
      const original = ledger.entries()[0];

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
          postedAt: times[1],
        },
      });
      expect(result.ok && Object.isFrozen(result.value)).toBe(true);
      expect(ledger.entries()).toEqual([original, result.ok && result.value]);
      expect(ledger.entries()[0]).toEqual({
        id: 'ent_1',
        sequence: 1,
        account: 'a',
        direction: 'credit',
        amount: 100,
        description: 'top up',
        postedAt: times[0],
      });
      expect(ledger.balance('a')).toBe(0);
    });

    it('turns a debit into a credit', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'b', direction: 'credit', amount: 500, description: '' });
      ledger.append({ account: 'a', direction: 'debit', amount: 40, description: 'fee' });
      const result = ledger.reverse('ent_2');
      expect(result).toMatchObject({
        ok: true,
        value: { id: 'ent_3', sequence: 3, account: 'a', direction: 'credit', amount: 40 },
      });
      expect(ledger.balance('a')).toBe(0);
      expect(ledger.balance('b')).toBe(500);
    });

    it('rejects reversing an entry twice without appending', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
      expect(ledger.reverse('ent_1').ok).toBe(true);

      const again = ledger.reverse('ent_1');

      expect(again).toEqual({
        ok: false,
        error: {
          code: 'ALREADY_REVERSED',
          message: 'entry ent_1 has already been reversed',
          entryId: 'ent_1',
        },
      });
      expect(ledger.entries()).toHaveLength(2);
    });

    it('rejects reversing a reversal without appending', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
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

    it('rejects an unknown entry id without appending', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });

      const result = ledger.reverse('ent_9');

      expect(result).toEqual({
        ok: false,
        error: {
          code: 'ENTRY_NOT_FOUND',
          message: 'entry ent_9 does not exist',
          entryId: 'ent_9',
        },
      });
      expect(ledger.entries()).toHaveLength(1);
      expect(createLedger({ clock }).reverse('ent_1')).toMatchObject({
        ok: false,
        error: { code: 'ENTRY_NOT_FOUND', entryId: 'ent_1' },
      });
    });

    it('does not treat an appended entry as a reversal because of its description', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });
      ledger.append({
        account: 'a',
        direction: 'debit',
        amount: 10,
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
});
