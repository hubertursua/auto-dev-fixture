import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Categories from '../../src/records/categories.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';

// Creation rejects categories that aren't allowed for the context, so the public
// API can't seed such records. To check that `list` still leaves them out, this
// file lets any category through while seeding, then restores the real lists.
const seeding = vi.hoisted(() => ({ allowAny: false }));

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Categories>();
  return {
    ...actual,
    listAllowedCategories: (context: Parameters<typeof actual.listAllowedCategories>[0]) =>
      seeding.allowAny
        ? ({ includes: () => true } as unknown as readonly string[])
        : actual.listAllowedCategories(context),
  };
});

const clock = () => new Date('2025-05-01T09:30:00Z');

const refund = (reference: string, category: string): RecordInput => ({
  context: 'refund',
  category,
  amount: 900,
  reference,
});

const seeded = (inputs: readonly RecordInput[]) => {
  const store = createRecordStore({ clock });
  seeding.allowAny = true;
  try {
    store.createRecords(inputs);
  } finally {
    seeding.allowAny = false;
  }
  return store;
};

const references = (result: ReturnType<ReturnType<typeof createRecordStore>['list']>) =>
  result.ok ? result.value.items.map((record) => record.reference) : result;

afterEach(() => {
  seeding.allowAny = false;
});

describe('list leaves out records whose category is not allowed for their context', () => {
  it('omits refunds with invoice categories from the items and the total', () => {
    const store = seeded([
      refund('RF-1', 'duplicate'),
      refund('RF-2', 'goods'),
      refund('RF-3', 'shipping'),
      refund('RF-4', 'not_received'),
    ]);
    const result = store.list('refund');
    expect(result).toMatchObject({ ok: true, value: { total: 2 } });
    expect(references(result)).toEqual(['RF-1', 'RF-4']);
  });

  it('filters before paginating, so pages stay full and the total is right', () => {
    const store = seeded([
      refund('RF-1', 'duplicate'),
      refund('RF-2', 'goods'),
      refund('RF-3', 'fraudulent'),
      refund('RF-4', 'shipping'),
      refund('RF-5', 'requested_by_customer'),
    ]);
    const first = store.list('refund', { page: 1, pageSize: 2 });
    expect(first).toMatchObject({ ok: true, value: { total: 3 } });
    expect(references(first)).toEqual(['RF-1', 'RF-3']);
    expect(references(store.list('refund', { page: 2, pageSize: 2 }))).toEqual(['RF-5']);
  });

  it('matches categories exactly', () => {
    const store = seeded([refund('RF-1', 'Duplicate'), refund('RF-2', 'duplicate')]);
    expect(references(store.list('refund'))).toEqual(['RF-2']);
  });

  it("omits another context's category and does not list it under that context", () => {
    const store = seeded([
      refund('RF-1', 'fee'),
      { context: 'adjustment', category: 'fee', amount: 50, reference: 'ADJ-1' },
    ]);
    expect(store.list('refund')).toMatchObject({ ok: true, value: { total: 0, items: [] } });
    expect(references(store.list('adjustment'))).toEqual(['ADJ-1']);
  });
});
