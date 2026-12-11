/** `YYYY-MM-DD` of `date`'s UTC calendar day. */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** True when `date`'s UTC day is Monday to Friday and not listed in `holidays` (`YYYY-MM-DD`). */
export function isBusinessDay(date: Date, holidays: readonly string[] = []): boolean {
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays.includes(toIsoDate(date));
}

/** Midnight UTC of the first business day after `date`'s UTC day. */
export function nextBusinessDay(date: Date, holidays: readonly string[] = []): Date {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  do {
    next.setUTCDate(next.getUTCDate() + 1);
  } while (!isBusinessDay(next, holidays));
  return next;
}

/**
 * `YYYY-MM-DD` of the day a payout requested at `requestedAt` settles. A request
 * on a business day before `cutoffHour` (UTC) counts as made that day; any
 * other request counts as made on the next business day. The payout settles on
 * the first business day after the day its request counts as made.
 */
export function settlementDate(
  requestedAt: Date,
  cutoffHour: number,
  holidays: readonly string[] = [],
): string {
  const countsOn =
    isBusinessDay(requestedAt, holidays) && requestedAt.getUTCHours() < cutoffHour
      ? requestedAt
      : nextBusinessDay(requestedAt, holidays);
  return toIsoDate(nextBusinessDay(countsOn, holidays));
}
