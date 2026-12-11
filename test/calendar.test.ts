import { describe, expect, it } from 'vitest';
import { isBusinessDay, nextBusinessDay, settlementDate, toIsoDate } from '../src/calendar.js';

describe('calendar', () => {
  it('formats the UTC day', () => {
    expect(toIsoDate(new Date('2025-07-07T23:59:59Z'))).toBe('2025-07-07');
  });

  it('treats weekends and holidays as non-business days', () => {
    expect(isBusinessDay(new Date('2025-07-07T12:00:00Z'))).toBe(true); // Monday
    expect(isBusinessDay(new Date('2025-07-12T12:00:00Z'))).toBe(false); // Saturday
    expect(isBusinessDay(new Date('2025-07-04T12:00:00Z'), ['2025-07-04'])).toBe(false);
  });

  it('finds the next business day', () => {
    expect(toIsoDate(nextBusinessDay(new Date('2025-07-07T18:00:00Z')))).toBe('2025-07-08');
    expect(toIsoDate(nextBusinessDay(new Date('2025-07-11T09:00:00Z')))).toBe('2025-07-14');
    expect(toIsoDate(nextBusinessDay(new Date('2025-07-03T09:00:00Z'), ['2025-07-04']))).toBe(
      '2025-07-07',
    );
  });

  describe('settlementDate', () => {
    const config = { settlementCutoffHour: 15, holidays: [] };

    it('settles the next business day for a request before the cutoff', () => {
      expect(settlementDate(new Date('2025-07-01T08:00:00Z'), config)).toBe('2025-07-02'); // Tue
      expect(settlementDate(new Date('2025-07-11T14:59:59.999Z'), config)).toBe('2025-07-14'); // Fri
    });

    it('treats a request at or after the cutoff as made on the next business day', () => {
      expect(settlementDate(new Date('2025-07-01T15:00:00Z'), config)).toBe('2025-07-03');
      expect(settlementDate(new Date('2025-07-11T15:00:00Z'), config)).toBe('2025-07-15'); // Fri
      expect(settlementDate(new Date('2025-07-11T23:59:59Z'), config)).toBe('2025-07-15');
    });

    it('treats a weekend request as made on the next business day', () => {
      expect(settlementDate(new Date('2025-07-12T08:00:00Z'), config)).toBe('2025-07-15'); // Sat
      expect(settlementDate(new Date('2025-07-13T08:00:00Z'), config)).toBe('2025-07-15'); // Sun
    });

    it('skips holidays, both as the request day and the settlement day', () => {
      const holidays = { settlementCutoffHour: 15, holidays: ['2025-07-04'] };
      expect(settlementDate(new Date('2025-07-03T08:00:00Z'), holidays)).toBe('2025-07-07');
      expect(settlementDate(new Date('2025-07-04T08:00:00Z'), holidays)).toBe('2025-07-08');
    });

    it('uses the configured cutoff hour', () => {
      const early = { settlementCutoffHour: 9, holidays: [] };
      expect(settlementDate(new Date('2025-07-01T08:59:59Z'), early)).toBe('2025-07-02');
      expect(settlementDate(new Date('2025-07-01T09:00:00Z'), early)).toBe('2025-07-03');
    });
  });
});
