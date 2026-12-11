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
    const settles = (at: string, cutoffHour = 15, holidays: readonly string[] = []) =>
      settlementDate(new Date(at), cutoffHour, holidays);

    it('settles the next business day for a request before the cutoff', () => {
      expect(settles('2025-07-01T08:00:00Z')).toBe('2025-07-02'); // Tuesday
      expect(settles('2025-07-01T14:59:59.999Z')).toBe('2025-07-02');
    });

    it('counts a request at or after the cutoff as made on the next business day', () => {
      expect(settles('2025-07-01T15:00:00Z')).toBe('2025-07-03');
      expect(settles('2025-07-01T23:59:59Z')).toBe('2025-07-03');
      expect(settles('2025-07-04T15:00:00Z')).toBe('2025-07-08'); // Friday → Monday → Tuesday
    });

    it('counts a weekend or holiday request as made on the next business day', () => {
      expect(settles('2025-07-05T10:00:00Z')).toBe('2025-07-08'); // Saturday
      expect(settles('2025-07-04T09:00:00Z', 15, ['2025-07-04'])).toBe('2025-07-08');
    });

    it('skips holidays when picking the settlement day', () => {
      expect(settles('2025-07-03T09:00:00Z', 15, ['2025-07-04'])).toBe('2025-07-07');
    });

    it('uses the given cutoff hour', () => {
      expect(settles('2025-07-01T15:30:00Z', 16)).toBe('2025-07-02');
      expect(settles('2025-07-01T09:00:00Z', 9)).toBe('2025-07-03');
    });
  });
});
