import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Categories from '../../src/records/categories.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';

// createRecord rejects categories not allowed for the context, so the store can't
// normally hold such records. To check that list() leaves them out anyway, this file
// swaps in a category table that can be narrowed after the records are created.
const refundCategories = vi.hoisted(() => ['duplicate', 'fraudulent']);

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Categories>();
  return {
    ...actual,
    listAllowedCategories: (context: Categories.RecordContext) =>
      context === 'refund' ? refundCategories : actual.listAllowedCategories(context),
  };
});

const clock = () => new Date('2025-05-01T09:30:00Z');

const refund = (category: string, reference: string): RecordInput => ({
  context: 'refund',
  category,
  amount: 900,
  reference,
});

/** Creates the refunds while invoice categories are allowed, then disallows them. */
const storeWith = (inputs: readonly RecordInput[]) => {
  const allowedLength = refundCategories.length;
  refundCategories.push('goods', 'shipping');
  const store = createRecordStore({ clock });
  store.createRecords(inputs);
  refundCategories.length = allowedLength;
  return store;
};

describe('list leaves out records whose category is not allowed for the context', () => {
  beforeEach(() => {
    refundCategories.splice(0, refundCategories.length, 'duplicate', 'fraudulent');
  });

  it('omits them from items and total', () => {
    const store = storeWith([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('shipping', 'RF-3'),
      refund('fraudulent', 'RF-4'),
    ]);
    const result = store.list('refund');
    expect(result).toMatchObject({ ok: true, value: { total: 2 } });
    expect(result.ok && result.value.items.map((r) => r.reference)).toEqual(['RF-1', 'RF-4']);
  });

  it('fills each page with allowed records only', () => {
    const store = storeWith([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('fraudulent', 'RF-3'),
      refund('shipping', 'RF-4'),
      refund('duplicate', 'RF-5'),
    ]);
    const page1 = store.list('refund', { page: 1, pageSize: 2 });
    const page2 = store.list('refund', { page: 2, pageSize: 2 });
    expect(page1).toMatchObject({ ok: true, value: { total: 3 } });
    expect(page1.ok && page1.value.items.map((r) => r.reference)).toEqual(['RF-1', 'RF-3']);
    expect(page2.ok && page2.value.items.map((r) => r.reference)).toEqual(['RF-5']);
  });

  it('still returns them from get', () => {
    const store = storeWith([refund('goods', 'RF-1')]);
    expect(store.get('rec_1')).toMatchObject({ category: 'goods', reference: 'RF-1' });
  });
});
