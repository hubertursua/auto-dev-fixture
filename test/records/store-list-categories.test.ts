import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as categories from '../../src/records/categories.js';
import type { RecordContext } from '../../src/records/categories.js';
import { createRecordStore } from '../../src/records/store.js';

// The store rejects disallowed categories on create, so a stored record can only
// carry one if the allowed set changes after it was created. Widen the set while
// seeding, then restore it, to check that `list` leaves such records out.
const extraCategories = vi.hoisted(() => new Map<string, readonly string[]>());

vi.mock('../../src/records/categories.js', async (importOriginal) => {
  const actual = await importOriginal<typeof categories>();
  return {
    ...actual,
    listAllowedCategories: (context: RecordContext) => [
      ...actual.listAllowedCategories(context),
      ...(extraCategories.get(context) ?? []),
    ],
  };
});

const clock = () => new Date('2025-05-01T09:30:00Z');

const seed = (context: RecordContext, categories: readonly string[], extra: readonly string[]) => {
  const store = createRecordStore({ clock });
  extraCategories.set(context, extra);
  categories.forEach((category, i) => {
    store.createRecord({
      context,
      category,
      amount: 100,
      reference: `${category}-${String(i + 1)}`,
    });
  });
  extraCategories.clear();
  return store;
};

afterEach(() => {
  extraCategories.clear();
});

describe('list leaves out records whose category is not allowed for the context', () => {
  it('omits invoice categories from the refund list', () => {
    const store = seed(
      'refund',
      ['duplicate', 'goods', 'requested_by_customer', 'shipping'],
      ['goods', 'shipping'],
    );
    const result = store.list('refund');
    expect(result).toMatchObject({ ok: true, value: { total: 2 } });
    expect(result.ok && result.value.items.map((r) => r.category)).toEqual([
      'duplicate',
      'requested_by_customer',
    ]);
    // The records are still stored; they are only left out of the list.
    expect(store.get('rec_2')?.category).toBe('goods');
  });

  it('filters before paging, so total and pages only count allowed records', () => {
    const store = seed(
      'refund',
      ['duplicate', 'goods', 'fraudulent', 'shipping', 'not_received'],
      ['goods', 'shipping'],
    );
    const page = (n: number) => {
      const result = store.list('refund', { page: n, pageSize: 2 });
      expect(result).toMatchObject({ ok: true, value: { total: 3 } });
      return result.ok && result.value.items.map((r) => r.category);
    };
    expect(page(1)).toEqual(['duplicate', 'fraudulent']);
    expect(page(2)).toEqual(['not_received']);
    expect(page(3)).toEqual([]);
  });

  it('applies to other contexts too', () => {
    const store = seed('invoice', ['services', 'fee'], ['fee']);
    const result = store.list('invoice');
    expect(result).toMatchObject({ ok: true, value: { total: 1 } });
    expect(result.ok && result.value.items.map((r) => r.category)).toEqual(['services']);
  });
});
