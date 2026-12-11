import type { PaymentRecord } from './store.js';

/** Column order of {@link toCsvRow}. */
export const CSV_COLUMNS = [
  'id',
  'context',
  'category',
  'amount',
  'currency',
  'reference',
  'createdAt',
] as const;

function escapeField(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** One CSV line for `record`, with the fields in {@link CSV_COLUMNS} order. */
export function toCsvRow(record: PaymentRecord): string {
  return [
    record.id,
    record.context,
    record.category,
    String(record.amount),
    record.currency,
    record.reference,
    record.createdAt.toISOString(),
  ]
    .map(escapeField)
    .join(',');
}
