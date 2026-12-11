import { describe, expect, it } from 'vitest';
import { defaultConfig, withOverrides } from '../src/config.js';
import {
  defaultCurrency,
  isSupportedCurrency,
  minPayoutAmountFor,
  resolveCurrency,
} from '../src/currency.js';
import { balanceOf } from '../src/ledger/balance.js';
import { createLedger } from '../src/ledger/ledger.js';
import { createPayoutService } from '../src/payouts/service.js';
import { createRecordStore, type RecordInput } from '../src/records/store.js';
import { createWalletStore } from '../src/wallet/wallet.js';

const at = new Date('2025-09-01T10:00:00Z');
const clock = () => at;
const config = withOverrides({
  currencies: ['EUR', 'USD', 'JPY'],
  minPayoutAmounts: { JPY: 1 },
});

describe('currency config', () => {
  it('defaults to USD only', () => {
    expect(defaultConfig.currencies).toEqual(['USD']);
    expect(defaultCurrency(defaultConfig)).toBe('USD');
    expect(Object.isFrozen(defaultConfig.currencies)).toBe(true);
  });

  it('uses the first listed currency as the default', () => {
    expect(defaultCurrency(config)).toBe('EUR');
    expect(isSupportedCurrency(config, 'JPY')).toBe(true);
    expect(isSupportedCurrency(config, 'GBP')).toBe(false);
  });

  it('lets minPayoutAmounts override the minimum for the currencies it lists', () => {
    expect(minPayoutAmountFor(config, 'JPY')).toBe(1);
    expect(minPayoutAmountFor(config, 'EUR')).toBe(100);
    expect(minPayoutAmountFor(defaultConfig, 'USD')).toBe(100);
  });

  it('rejects an empty or malformed currency list', () => {
    expect(() => withOverrides({ currencies: [] })).toThrow();
    expect(() => withOverrides({ currencies: ['usd'] })).toThrow();
  });

  it('resolves a currency or reports UNSUPPORTED_CURRENCY', () => {
    expect(resolveCurrency(config)).toEqual({ ok: true, value: 'EUR' });
    expect(resolveCurrency(config, 'GBP')).toEqual({
      ok: false,
      error: {
        code: 'UNSUPPORTED_CURRENCY',
        message: 'currency GBP is not supported',
        currency: 'GBP',
      },
    });
  });
});

describe('multi-currency wallets', () => {
  it('opens a wallet in the default currency or the one given', () => {
    const wallets = createWalletStore({ config });
    expect(wallets.open('eur')).toEqual({
      ok: true,
      value: { id: 'eur', currency: 'EUR', balance: 0 },
    });
    expect(wallets.open('jpy', 'JPY')).toMatchObject({ ok: true, value: { currency: 'JPY' } });
    expect(wallets.deposit('jpy', 500)).toMatchObject({ value: { currency: 'JPY', balance: 500 } });
    expect(wallets.withdraw('jpy', 100)).toMatchObject({ value: { currency: 'JPY' } });
    expect(wallets.get('jpy')).toMatchObject({ value: { currency: 'JPY', balance: 400 } });
  });

  it('refuses an unsupported currency and opens nothing', () => {
    const wallets = createWalletStore({ config });
    expect(wallets.open('gbp', 'GBP')).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_CURRENCY', currency: 'GBP' },
    });
    expect(wallets.get('gbp')).toMatchObject({ ok: false, error: { code: 'WALLET_NOT_FOUND' } });
    expect(createWalletStore().open('w', 'EUR')).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_CURRENCY' },
    });
  });
});

describe('multi-currency ledger', () => {
  it('stamps entries with their currency and refuses unsupported ones', () => {
    const ledger = createLedger({ clock, config });
    expect(
      ledger.append({ account: 'a', direction: 'credit', amount: 10, description: '' }),
    ).toMatchObject({ ok: true, value: { currency: 'EUR' } });
    expect(
      ledger.append({
        account: 'a',
        direction: 'credit',
        amount: 10,
        currency: 'GBP',
        description: '',
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_CURRENCY', currency: 'GBP' } });
    expect(ledger.entries()).toHaveLength(1);
  });

  it('reports invalid amounts before unsupported currencies', () => {
    const ledger = createLedger({ clock, config });
    expect(
      ledger.append({
        account: 'a',
        direction: 'credit',
        amount: 0,
        currency: 'GBP',
        description: '',
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_AMOUNT' } });
  });

  it('keeps balances per currency', () => {
    const ledger = createLedger({ clock, config });
    ledger.append({ account: 'a', direction: 'credit', amount: 500, description: '' });
    ledger.append({
      account: 'a',
      direction: 'credit',
      amount: 7,
      currency: 'JPY',
      description: '',
    });
    ledger.append({
      account: 'a',
      direction: 'debit',
      amount: 2,
      currency: 'JPY',
      description: '',
    });
    expect(ledger.balance('a')).toBe(500);
    expect(ledger.balance('a', 'EUR')).toBe(500);
    expect(ledger.balance('a', 'JPY')).toBe(5);
    expect(ledger.balance('a', 'USD')).toBe(0);

    const entries = ledger.entries();
    expect(balanceOf(entries, 'a')).toBe(505);
    expect(balanceOf(entries, 'a', 'JPY')).toBe(5);
  });
});

describe('multi-currency payouts', () => {
  const setup = () => {
    const wallets = createWalletStore({ config });
    const ledger = createLedger({ clock, config });
    const payouts = createPayoutService({ wallets, ledger, clock, config });
    wallets.open('eur');
    wallets.open('jpy', 'JPY');
    wallets.deposit('eur', 10_000);
    wallets.deposit('jpy', 10_000);
    return { wallets, ledger, payouts };
  };

  it("pays out in the wallet's currency and debits the ledger in it", () => {
    const { ledger, payouts } = setup();
    const result = payouts.request('jpy', 5);
    expect(result).toMatchObject({ ok: true, value: { currency: 'JPY', amount: 5 } });
    if (!result.ok) return;
    const id = result.value.id;
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(payouts.markPaid(id)).toMatchObject({ ok: true, value: { currency: 'JPY' } });
    expect(ledger.entries('jpy')).toMatchObject([
      { direction: 'debit', amount: 5, currency: 'JPY' },
    ]);
    expect(ledger.balance('jpy', 'JPY')).toBe(-5);
  });

  it("applies the currency's own minimum", () => {
    const { payouts } = setup();
    expect(payouts.request('jpy', 1).ok).toBe(true);
    expect(payouts.request('eur', 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
    });
    const strict = createPayoutService({
      ...setup(),
      clock,
      config: withOverrides({ ...config, minPayoutAmounts: { JPY: 50 } }),
    });
    expect(strict.request('jpy', 49)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 50, requested: 49 },
    });
  });

  it('reports an unknown wallet before the minimum, but after an invalid amount', () => {
    const { payouts } = setup();
    expect(payouts.request('missing', 1)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND', walletId: 'missing' },
    });
    expect(payouts.request('missing', -1)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_AMOUNT' },
    });
  });
});

describe('multi-currency records', () => {
  const input = (reference: string, currency?: string): RecordInput => ({
    context: 'invoice',
    category: 'goods',
    amount: 1_000,
    reference,
    ...(currency === undefined ? {} : { currency }),
  });

  it('stamps records with their currency', () => {
    const store = createRecordStore({ clock, config });
    expect(store.createRecord(input('A')).currency).toBe('EUR');
    expect(store.createRecord(input('B', 'JPY')).currency).toBe('JPY');
  });

  it('throws for an unsupported currency, creating nothing', () => {
    const store = createRecordStore({ clock, config });
    expect(() => store.createRecord(input('A', 'GBP'))).toThrow('currency GBP is not supported');
    expect(() => store.createRecords([input('B'), input('C', 'GBP')])).toThrow();
    expect(store.list('invoice')).toMatchObject({ ok: true, value: { total: 0 } });
  });

  it('filters the list by currency before paging', () => {
    const store = createRecordStore({ clock, config });
    store.createRecords([
      input('E1'),
      input('J1', 'JPY'),
      input('E2'),
      input('J2', 'JPY'),
      input('J3', 'JPY'),
    ]);
    const page = store.list('invoice', { currency: 'JPY', page: 2, pageSize: 2 });
    expect(page).toMatchObject({ ok: true, value: { page: 2, pageSize: 2, total: 3 } });
    expect(page.ok && page.value.items.map((r) => r.reference)).toEqual(['J3']);
    expect(store.list('invoice')).toMatchObject({ ok: true, value: { total: 5 } });
    expect(store.list('invoice', { currency: 'USD' })).toMatchObject({
      ok: true,
      value: { total: 0 },
    });
  });
});
