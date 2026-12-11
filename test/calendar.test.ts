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
    const settles = (iso: string, holidays: string[] = []) =>
      settlementDate(new Date(iso), 15, holidays);

    it('settles the next business day for a request before the cutoff', () => {
      expect(settles('2025-07-07T00:00:00Z')).toBe('2025-07-08'); // Monday
      expect(settles('2025-07-07T14:59:59Z')).toBe('2025-07-08');
      expect(settles('2025-07-11T14:00:00Z')).toBe('2025-07-14'); // Friday → Monday
    });

    it('counts a request at or after the cutoff as made the next business day', () => {
      expect(settles('2025-07-07T15:00:00Z')).toBe('2025-07-09');
      expect(settles('2025-07-07T23:59:59Z')).toBe('2025-07-09');
      expect(settles('2025-07-11T15:00:00Z')).toBe('2025-07-15'); // Friday → Tuesday
    });

    it('counts a request on a weekend or holiday as made the next business day', () => {
      expect(settles('2025-07-12T09:00:00Z')).toBe('2025-07-15'); // Saturday
      expect(settles('2025-07-13T20:00:00Z')).toBe('2025-07-15'); // Sunday
      expect(settles('2025-07-04T09:00:00Z', ['2025-07-04'])).toBe('2025-07-08');
    });

    it('skips holidays when picking the settlement day', () => {
      expect(settles('2025-07-03T09:00:00Z', ['2025-07-04'])).toBe('2025-07-07');
      expect(settles('2025-07-03T16:00:00Z', ['2025-07-04', '2025-07-07'])).toBe('2025-07-09');
    });

    it('honours the cutoff hour it is given', () => {
      expect(settlementDate(new Date('2025-07-07T10:00:00Z'), 10)).toBe('2025-07-09');
      expect(settlementDate(new Date('2025-07-07T09:59:59Z'), 10)).toBe('2025-07-08');
    });
  });
});
