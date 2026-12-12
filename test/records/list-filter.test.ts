import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Categories from '../../src/records/categories.js';
import type { RecordContext } from '../../src/records/categories.js';
import { createRecordStore, type RecordStore } from '../../src/records/store.js';

// Creation rejects categories that aren't allowed for their context, so the
// only way to get such a record into a store (as older data would be) is to
// switch that check off while seeding. `list` must still leave them out.
const categoryCheck = vi.hoisted(() => ({ bypass: false }));

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Categories>();
  return {
    ...actual,
    isAllowedCategory: (context: RecordContext, category: string) =>
      categoryCheck.bypass || actual.isAllowedCategory(context, category),
  };
});

const clock = () => new Date('2025-05-01T09:30:00Z');

function seed(records: readonly [RecordContext, string, string][]): RecordStore {
  const store = createRecordStore({ clock });
  categoryCheck.bypass = true;
  try {
    for (const [context, category, reference] of records) {
      store.createRecord({ context, category, amount: 100, reference });
    }
  } finally {
    categoryCheck.bypass = false;
  }
  return store;
}

const references = (store: RecordStore, context: RecordContext, page = 1, pageSize = 20) => {
  const result = store.list(context, { page, pageSize });
  return result.ok ? result.value.items.map((r) => r.reference) : result.error;
};

afterEach(() => {
  categoryCheck.bypass = false;
});

describe('list leaves out records whose category is not allowed for their context', () => {
  it('omits refunds filed under invoice categories', () => {
    const store = seed([
      ['refund', 'duplicate', 'RF-1'],
      ['refund', 'goods', 'RF-2'],
      ['refund', 'not_received', 'RF-3'],
      ['refund', 'shipping', 'RF-4'],
    ]);
    expect(references(store, 'refund')).toEqual(['RF-1', 'RF-3']);
    expect(store.list('refund')).toMatchObject({ ok: true, value: { total: 2 } });
  });

  it('applies to invoices and adjustments too', () => {
    const store = seed([
      ['invoice', 'services', 'INV-1'],
      ['invoice', 'fee', 'INV-2'],
      ['adjustment', 'goods', 'ADJ-1'],
      ['adjustment', 'write_off', 'ADJ-2'],
    ]);
    expect(references(store, 'invoice')).toEqual(['INV-1']);
    expect(references(store, 'adjustment')).toEqual(['ADJ-2']);
  });

  it('matches categories exactly', () => {
    const store = seed([
      ['refund', 'Duplicate', 'RF-1'],
      ['refund', ' duplicate', 'RF-2'],
      ['refund', 'duplicate', 'RF-3'],
    ]);
    expect(references(store, 'refund')).toEqual(['RF-3']);
  });

  it('pages over listed records only, and total excludes hidden ones', () => {
    const store = seed([
      ['refund', 'duplicate', 'RF-1'],
      ['refund', 'goods', 'RF-2'],
      ['refund', 'fraudulent', 'RF-3'],
      ['refund', 'not_received', 'RF-4'],
      ['refund', 'requested_by_customer', 'RF-5'],
    ]);
    expect(references(store, 'refund', 1, 2)).toEqual(['RF-1', 'RF-3']);
    expect(references(store, 'refund', 2, 2)).toEqual(['RF-4', 'RF-5']);
    expect(references(store, 'refund', 3, 2)).toEqual([]);
    expect(store.list('refund', { pageSize: 2 })).toMatchObject({
      ok: true,
      value: { total: 4 },
    });
  });

  it('still returns a hidden record by id', () => {
    const store = seed([['refund', 'goods', 'RF-1']]);
    expect(references(store, 'refund')).toEqual([]);
    expect(store.get('rec_1')).toMatchObject({ category: 'goods', reference: 'RF-1' });
  });
});
