import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as categories from '../../src/records/categories.js';
import type { RecordContext } from '../../src/records/categories.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';

// createRecord now rejects categories that aren't allowed for their context, so
// the only way a store holds such a record is if it was written before the
// rules tightened. Simulate that by letting the test change the allowed
// categories between creating records and listing them.
const rules = vi.hoisted(() => ({ lenient: true }));

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof categories>();
  return {
    ...actual,
    listAllowedCategories: (context: RecordContext): readonly string[] =>
      rules.lenient
        ? [...actual.listAllowedCategories(context), 'goods', 'shipping', 'Duplicate']
        : actual.listAllowedCategories(context),
  };
});

const createdAt = new Date('2025-05-01T09:30:00Z');
const clock = () => createdAt;

const refund = (category: string, reference: string): RecordInput => ({
  context: 'refund',
  category,
  amount: 900,
  reference,
});

const references = (store: ReturnType<typeof createRecordStore>, page: number, pageSize = 2) => {
  const result = store.list('refund', { page, pageSize });
  return result.ok ? result.value.items.map((r) => r.reference) : result;
};

describe('list leaves out records whose category is not allowed for the context', () => {
  beforeEach(() => {
    rules.lenient = true;
  });

  it('leaves invoice categories out of the refund list', () => {
    const store = createRecordStore({ clock });
    store.createRecords([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('shipping', 'RF-3'),
    ]);
    rules.lenient = false;

    const result = store.list('refund');
    expect(result).toMatchObject({ ok: true, value: { total: 1 } });
    expect(result.ok && result.value.items.map((r) => r.reference)).toEqual(['RF-1']);
    // The record is hidden from list, not deleted.
    expect(store.get('rec_2')?.category).toBe('goods');
  });

  it('matches categories exactly', () => {
    const store = createRecordStore({ clock });
    store.createRecords([refund('Duplicate', 'RF-1'), refund('duplicate', 'RF-2')]);
    rules.lenient = false;

    expect(references(store, 1, 10)).toEqual(['RF-2']);
  });

  it('counts and pages only the allowed records', () => {
    const store = createRecordStore({ clock });
    store.createRecords([
      refund('goods', 'RF-1'),
      refund('duplicate', 'RF-2'),
      refund('shipping', 'RF-3'),
      refund('fraudulent', 'RF-4'),
      refund('not_received', 'RF-5'),
    ]);
    rules.lenient = false;

    expect(store.list('refund', { pageSize: 2 })).toMatchObject({
      ok: true,
      value: { page: 1, pageSize: 2, total: 3 },
    });
    expect(references(store, 1)).toEqual(['RF-2', 'RF-4']);
    expect(references(store, 2)).toEqual(['RF-5']);
    expect(references(store, 3)).toEqual([]);
  });
});
