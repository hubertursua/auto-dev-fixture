import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Categories from '../../src/records/categories.js';
import { ALLOWED_CATEGORIES, type RecordContext } from '../../src/records/categories.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';

// Creation rejects disallowed categories, so a stored record can only carry
// one if the allowed list changes after it was created. Make the list mutable
// to get such records into the store.
const allowed = vi.hoisted(() => ({ refund: [] as string[], invoice: [] as string[] }));

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Categories>();
  return {
    ...actual,
    listAllowedCategories: (context: RecordContext) =>
      context === 'refund' || context === 'invoice'
        ? allowed[context]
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

describe('list leaves out records whose category is not allowed', () => {
  // Start from the real lists, widened so records with a since-disallowed
  // category can be stored; each test then narrows them back.
  beforeEach(() => {
    allowed.refund = [...ALLOWED_CATEGORIES.refund, 'goods', 'shipping'];
    allowed.invoice = [...ALLOWED_CATEGORIES.invoice, 'fee'];
  });

  const seeded = () => {
    const store = createRecordStore({ clock });
    store.createRecords([
      refund('duplicate', 'RF-1'),
      refund('goods', 'RF-2'),
      refund('shipping', 'RF-3'),
      refund('not_received', 'RF-4'),
      refund('requested_by_customer', 'RF-5'),
    ]);
    allowed.refund = [...ALLOWED_CATEGORIES.refund];
    return store;
  };

  it('leaves invoice categories out of the refund list', () => {
    const result = seeded().list('refund');
    expect(result).toMatchObject({ ok: true, value: { total: 3 } });
    expect(result.ok && result.value.items.map((r) => r.reference)).toEqual([
      'RF-1',
      'RF-4',
      'RF-5',
    ]);
  });

  it('pages over the listed records only', () => {
    const store = seeded();
    const pages = [1, 2, 3, 4].map((page) => store.list('refund', { page, pageSize: 1 }));
    expect(pages.map((p) => p.ok && p.value.items.map((r) => r.reference))).toEqual([
      ['RF-1'],
      ['RF-4'],
      ['RF-5'],
      [],
    ]);
    expect(pages.every((p) => p.ok && p.value.total === 3)).toBe(true);
  });

  it('matches categories exactly', () => {
    const store = createRecordStore({ clock });
    allowed.refund = ['Duplicate'];
    store.createRecord(refund('Duplicate', 'RF-1'));
    allowed.refund = [...ALLOWED_CATEGORIES.refund];
    expect(store.list('refund')).toMatchObject({ ok: true, value: { total: 0 } });
  });

  it('applies to every context', () => {
    const store = createRecordStore({ clock });
    store.createRecords([
      { context: 'invoice', category: 'services', amount: 100, reference: 'INV-1' },
      { context: 'invoice', category: 'fee', amount: 100, reference: 'INV-2' },
    ]);
    allowed.invoice = [...ALLOWED_CATEGORIES.invoice];
    const result = store.list('invoice');
    expect(result.ok && result.value.items.map((r) => r.reference)).toEqual(['INV-1']);
  });

  it('still returns a left-out record by id', () => {
    const store = seeded();
    expect(store.get('rec_2')).toMatchObject({ reference: 'RF-2', category: 'goods' });
  });
});
