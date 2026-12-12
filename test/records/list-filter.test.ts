import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Categories from '../../src/records/categories.js';
import { createRecordStore, type RecordInput, type RecordStore } from '../../src/records/store.js';

// `createRecord` rejects categories that aren't allowed for the context, so the
// public API can't store the records `list` must leave out. While seeding, the
// stub adds the seeded categories to every context's allowed list, so they get
// stored; `list` is then exercised with the real categories.
const stub = vi.hoisted(() => ({ extra: [] as string[] }));

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Categories>();
  return {
    ...actual,
    listAllowedCategories: (context: Categories.RecordContext): readonly string[] => [
      ...actual.listAllowedCategories(context),
      ...stub.extra,
    ],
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

function seed(inputs: readonly RecordInput[]): RecordStore {
  const store = createRecordStore({ clock });
  stub.extra = inputs.map((input) => input.category);
  try {
    store.createRecords(inputs);
  } finally {
    stub.extra = [];
  }
  return store;
}

function references(store: RecordStore, ...args: Parameters<RecordStore['list']>): string[] {
  const result = store.list(...args);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.items.map((record) => record.reference);
}

describe('list leaves out records whose category is not allowed for their context', () => {
  afterEach(() => {
    stub.extra = [];
  });

  it('leaves invoice categories out of refunds', () => {
    const store = seed([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('shipping', 'RF-3'),
      refund('not_received', 'RF-4'),
    ]);
    expect(references(store, 'refund')).toEqual(['RF-1', 'RF-4']);
    expect(store.list('refund')).toMatchObject({ ok: true, value: { total: 2 } });
  });

  it('lists the same records when the category check allows them', () => {
    // Guards the test above: the seeded records are stored, and only the
    // category check hides them.
    const store = seed([refund('duplicate', 'RF-1'), refund('goods', 'RF-2')]);
    stub.extra = ['goods'];
    expect(references(store, 'refund')).toEqual(['RF-1', 'RF-2']);
  });

  it('filters before paging, so pages are full and total counts listed records only', () => {
    const store = seed([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('fraudulent', 'RF-3'),
      refund('shipping', 'RF-4'),
      refund('requested_by_customer', 'RF-5'),
    ]);
    expect(references(store, 'refund', { page: 1, pageSize: 2 })).toEqual(['RF-1', 'RF-3']);
    expect(references(store, 'refund', { page: 2, pageSize: 2 })).toEqual(['RF-5']);
    expect(store.list('refund', { pageSize: 2 })).toMatchObject({
      ok: true,
      value: { total: 3 },
    });
  });

  it('matches categories exactly', () => {
    const store = seed([refund('Duplicate', 'RF-1'), refund('duplicate', 'RF-2')]);
    expect(references(store, 'refund')).toEqual(['RF-2']);
  });

  it('keeps a category in its own context and out of others', () => {
    const store = seed([
      { context: 'invoice', category: 'goods', amount: 12_500, reference: 'INV-1' },
      refund('goods', 'RF-1'),
    ]);
    expect(references(store, 'invoice')).toEqual(['INV-1']);
    expect(references(store, 'refund')).toEqual([]);
  });
});
