import { sequentialIds, systemClock, type Clock } from '../clock.js';
import { defaultConfig, type Config } from '../config.js';
import { resolveCurrency } from '../currency.js';
import { err, ok, type InvalidPageError, type Result } from '../errors.js';
import { isRecordContext, type RecordContext } from './categories.js';

export interface RecordInput {
  readonly context: RecordContext;
  readonly category: string;
  /** Amount in minor units. */
  readonly amount: number;
  /** ISO 4217 code. Defaults to the default currency. */
  readonly currency?: string;
  /** Caller's reference, such as an invoice number. */
  readonly reference: string;
}

export interface PaymentRecord extends RecordInput {
  readonly id: string;
  readonly currency: string;
  readonly createdAt: Date;
}

export interface PageOptions {
  /** 1-based page number. Defaults to 1. */
  readonly page?: number;
  /** Defaults to the configured `defaultPageSize`. */
  readonly pageSize?: number;
}

export interface ListOptions extends PageOptions {
  /** Only list records in this currency. Paging and `total` apply after the filter. */
  readonly currency?: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface RecordStore {
  /** Throws if the input is incomplete or its currency is not supported. */
  createRecord(input: RecordInput): PaymentRecord;
  /** Creates every record or, if any input is invalid, none of them. */
  createRecords(inputs: readonly RecordInput[]): readonly PaymentRecord[];
  get(id: string): PaymentRecord | undefined;
  list(
    context: RecordContext,
    options?: ListOptions,
  ): Result<Page<PaymentRecord>, InvalidPageError>;
}

export interface RecordStoreOptions {
  readonly config?: Config;
  readonly clock?: Clock;
}

function assertComplete(input: RecordInput, config: Config): string {
  if (typeof input.context !== 'string' || !isRecordContext(input.context)) {
    throw new Error('context is required');
  }
  if (typeof input.category !== 'string' || input.category.trim() === '') {
    throw new Error('category is required');
  }
  if (typeof input.reference !== 'string' || input.reference.trim() === '') {
    throw new Error('reference is required');
  }
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new Error('amount must be a positive integer');
  }
  const currency = resolveCurrency(config, input.currency);
  if (!currency.ok) {
    throw new Error(currency.error.message);
  }
  return currency.value;
}

export function createRecordStore(options: RecordStoreOptions = {}): RecordStore {
  const config = options.config ?? defaultConfig;
  const clock = options.clock ?? systemClock;
  const nextId = sequentialIds('rec');
  const records = new Map<string, PaymentRecord>();

  const insert = (input: RecordInput, currency: string): PaymentRecord => {
    const record: PaymentRecord = Object.freeze({
      id: nextId(),
      context: input.context,
      category: input.category,
      amount: input.amount,
      currency,
      reference: input.reference,
      createdAt: clock(),
    });
    records.set(record.id, record);
    return record;
  };

  return {
    createRecord(input) {
      return insert(input, assertComplete(input, config));
    },

    createRecords(inputs) {
      // Validate every input before inserting any, so a bad one creates nothing.
      const checked = inputs.map((input) => ({ input, currency: assertComplete(input, config) }));
      return checked.map(({ input, currency }) => insert(input, currency));
    },

    get(id) {
      return records.get(id);
    },

    list(context, { page = 1, pageSize = config.defaultPageSize, currency } = {}) {
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > config.maxPageSize
      ) {
        return err({
          code: 'INVALID_PAGE',
          message: `page must be at least 1 and pageSize between 1 and ${String(config.maxPageSize)}`,
          page,
          pageSize,
        });
      }
      const matching = [...records.values()].filter(
        (record) =>
          record.context === context && (currency === undefined || record.currency === currency),
      );
      const start = (page - 1) * pageSize;
      return ok({
        items: matching.slice(start, start + pageSize),
        page,
        pageSize,
        total: matching.length,
      });
    },
  };
}
