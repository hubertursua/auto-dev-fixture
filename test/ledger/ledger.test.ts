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
    it('appends an opposite entry that cancels a credit out', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 100, description: 'top up' });
      ledger.append({ account: 'b', direction: 'credit', amount: 7, description: 'other' });

      const reversal = ledger.reverse('ent_1');

      expect(reversal).toEqual({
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
      expect(ledger.balance('a')).toBe(0);
      expect(ledger.balance('b')).toBe(7);
      expect(ledger.entries()).toHaveLength(3);
      expect(Object.isFrozen(ledger.entries()[2])).toBe(true);
    });

    it('turns a debit into a credit', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 500, description: '' });
      ledger.append({ account: 'a', direction: 'debit', amount: 120, description: 'fee' });

      const reversal = ledger.reverse('ent_2');

      expect(reversal).toMatchObject({
        ok: true,
        value: { account: 'a', direction: 'credit', amount: 120, description: 'reversal of ent_2' },
      });
      expect(ledger.balance('a')).toBe(500);
    });

    it('posts with the next id and sequence and the ledger clock', () => {
      let tick = 0;
      const ticking = () => new Date(Date.UTC(2025, 0, 1, 0, 0, ++tick));
      const ledger = createLedger({ clock: ticking });
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' });

      const reversal = ledger.reverse('ent_1');
      const after = ledger.append({
        account: 'a',
        direction: 'credit',
        amount: 1,
        description: '',
      });

      expect(reversal).toMatchObject({
        ok: true,
        value: { id: 'ent_2', sequence: 2, postedAt: new Date('2025-01-01T00:00:02Z') },
      });
      expect(after).toMatchObject({ ok: true, value: { id: 'ent_3', sequence: 3 } });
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

    it('reverses an entry only once', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
      ledger.reverse('ent_1');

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
      expect(ledger.balance('a')).toBe(0);
    });

    it('refuses to reverse a reversal', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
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

    it('reports an entry the ledger does not have', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });

      const result = ledger.reverse('ent_99');

      expect(result).toEqual({
        ok: false,
        error: {
          code: 'ENTRY_NOT_FOUND',
          message: expect.any(String) as string,
          entryId: 'ent_99',
        },
      });
      expect(ledger.entries()).toHaveLength(1);
      expect(
        ledger.append({ account: 'a', direction: 'credit', amount: 1, description: '' }),
      ).toMatchObject({ ok: true, value: { id: 'ent_2', sequence: 2 } });
    });

    it('does not treat an appended entry as a reversal because of its description', () => {
      const ledger = createLedger({ clock });
      ledger.append({ account: 'a', direction: 'credit', amount: 100, description: '' });
      ledger.append({
        account: 'a',
        direction: 'debit',
        amount: 100,
        description: 'reversal of ent_1',
      });

      expect(ledger.reverse('ent_2')).toMatchObject({ ok: true, value: { id: 'ent_3' } });
      expect(ledger.reverse('ent_1')).toMatchObject({ ok: true, value: { id: 'ent_4' } });
    });
  });
});
