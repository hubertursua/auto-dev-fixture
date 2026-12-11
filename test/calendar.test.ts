import { describe, expect, it } from 'vitest';
import { isBusinessDay, nextBusinessDay, toIsoDate } from '../src/calendar.js';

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
});
