import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Categories from '../../src/records/categories.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';

// Creation rejects categories that aren't allowed for the context, so the only
// way a stored record can carry one is if the allowed lists change after it
// was stored. Stub the check so records can be stored first, then narrowed.
const stub = vi.hoisted(() => ({ allowEverything: true }));

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Categories>();
  return {
    ...actual,
    isAllowedCategory: (...args: Parameters<typeof actual.isAllowedCategory>) =>
      stub.allowEverything || actual.isAllowedCategory(...args),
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

const storeWith = (inputs: readonly RecordInput[]) => {
  stub.allowEverything = true;
  const store = createRecordStore({ clock });
  store.createRecords(inputs);
  stub.allowEverything = false;
  return store;
};

describe('list leaves out records whose category is not allowed for their context', () => {
  beforeEach(() => {
    stub.allowEverything = true;
  });

  it('lists only refunds with refund categories', () => {
    const store = storeWith([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('shipping', 'RF-3'),
      refund('not_received', 'RF-4'),
      refund('fee', 'RF-5'),
      refund('Duplicate', 'RF-6'),
      refund(' duplicate', 'RF-7'),
    ]);
    const result = store.list('refund');
    expect(result).toMatchObject({ ok: true, value: { total: 2 } });
    expect(result.ok && result.value.items.map((r) => r.reference)).toEqual(['RF-1', 'RF-4']);
  });

  it('counts and pages only the listed records', () => {
    const store = storeWith([
      refund('goods', 'RF-1'),
      refund('duplicate', 'RF-2'),
      refund('shipping', 'RF-3'),
      refund('fraudulent', 'RF-4'),
      refund('not_received', 'RF-5'),
    ]);
    const first = store.list('refund', { page: 1, pageSize: 2 });
    const second = store.list('refund', { page: 2, pageSize: 2 });
    expect(first).toMatchObject({ ok: true, value: { total: 3 } });
    expect(first.ok && first.value.items.map((r) => r.reference)).toEqual(['RF-2', 'RF-4']);
    expect(second.ok && second.value.items.map((r) => r.reference)).toEqual(['RF-5']);
  });

  it('still returns a hidden record by id', () => {
    const store = storeWith([refund('goods', 'RF-1')]);
    expect(store.list('refund')).toMatchObject({ ok: true, value: { total: 0 } });
    expect(store.get('rec_1')).toMatchObject({ category: 'goods', reference: 'RF-1' });
  });
});
