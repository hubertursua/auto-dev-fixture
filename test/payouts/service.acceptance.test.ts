import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const clock = () => requestedAt;

let wallets: WalletStore;
let ledger: Ledger;

const fund = (amount: number): void => {
  wallets.open('w1');
  wallets.deposit('w1', amount);
};

const balance = (): number => {
  const wallet = wallets.get('w1');
  if (!wallet.ok) throw new Error(wallet.error.message);
  return wallet.value.balance;
};

const withFee = (payoutFee: number): PayoutService =>
  createPayoutService({ wallets, ledger, clock, config: withOverrides({ payoutFee }) });

const withDefaults = (): PayoutService => createPayoutService({ wallets, ledger, clock });

const requested = (payouts: PayoutService, amount: number): string => {
  const result = payouts.request('w1', amount);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.id;
};

beforeEach(() => {
  wallets = createWalletStore();
  ledger = createLedger({ clock });
});

describe('requesting a payout with a fee', () => {
  it('takes amount plus fee from the wallet and shows the fee on the pending payout', () => {
    fund(10_000);
    const result = withFee(250).request('w1', 4_000);
    expect(result).toMatchObject({
      ok: true,
      value: { walletId: 'w1', amount: 4_000, fee: 250, status: 'pending' },
    });
    expect(balance()).toBe(5_750);
  });

  it('succeeds when the balance is exactly amount plus fee', () => {
    fund(4_250);
    expect(withFee(250).request('w1', 4_000).ok).toBe(true);
    expect(balance()).toBe(0);
  });

  it('fails with amount plus fee requested when only the amount would fit', () => {
    fund(4_249);
    const payouts = withFee(250);
    expect(payouts.request('w1', 4_000)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS', available: 4_249, requested: 4_250 },
    });
    expect(balance()).toBe(4_249);
    expect(payouts.listOpen()).toEqual([]);
  });

  it('reports amount plus fee when the amount alone is already short', () => {
    fund(10_000);
    const payouts = withFee(250);
    expect(payouts.request('w1', 10_001)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS', requested: 10_251 },
    });
    expect(balance()).toBe(10_000);
    expect(payouts.listOpen()).toEqual([]);
  });

  it('accepts a payout of exactly the minimum and charges the fee on top', () => {
    fund(10_000);
    expect(withFee(250).request('w1', 100).ok).toBe(true);
    expect(balance()).toBe(9_650);
  });

  it('rejects an amount below the minimum even when amount plus fee is above it', () => {
    fund(10_000);
    const payouts = withFee(250);
    expect(payouts.request('w1', 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
    });
    expect(balance()).toBe(10_000);
    expect(payouts.listOpen()).toEqual([]);
  });

  it('refuses an amount plus fee beyond the safe integer range without reserving anything', () => {
    fund(10_000);
    const payouts = withFee(1);
    expect(payouts.request('w1', Number.MAX_SAFE_INTEGER)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_AMOUNT' },
    });
    expect(balance()).toBe(10_000);
    expect(payouts.listOpen()).toEqual([]);
  });
});

describe('the fee recorded on a payout', () => {
  it('stays on the payout through every status change', () => {
    fund(10_000);
    const payouts = withFee(250);
    const created = payouts.request('w1', 1_000);
    expect(created).toHaveProperty('value.fee', 250);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    const steps = [
      () => payouts.approve(id),
      () => payouts.startProcessing(id),
      () => payouts.markFailed(id),
      () => payouts.retry(id),
      () => payouts.approve(id),
      () => payouts.startProcessing(id),
      () => payouts.markPaid(id),
    ];
    for (const step of steps) {
      const result = step();
      expect(result).toHaveProperty('ok', true);
      expect(result).toHaveProperty('value.fee', 250);
      expect(payouts.get(id)).toHaveProperty('fee', 250);
    }
    expect(payouts.get(id)?.status).toBe('paid');
  });

  it('is 0 with the default config, before and after cancelling', () => {
    fund(10_000);
    const payouts = withDefaults();
    const created = payouts.request('w1', 1_000);
    expect(created).toHaveProperty('value.fee', 0);
    if (!created.ok) throw new Error(created.error.message);
    expect(payouts.cancel(created.value.id)).toHaveProperty('value.fee', 0);
    expect(payouts.get(created.value.id)).toHaveProperty('fee', 0);
  });
});

describe('ledger postings for a payout', () => {
  it('posts the payout debit and then a separate fee debit when marked paid', () => {
    fund(10_000);
    const payouts = withFee(250);
    const id = requested(payouts, 2_500);
    expect(id).toBe('po_1');
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(ledger.entries()).toEqual([]);
    expect(payouts.markPaid(id)).toMatchObject({ ok: true, value: { status: 'paid' } });
    expect(ledger.entries('w1')).toMatchObject([
      { direction: 'debit', amount: 2_500, description: 'payout po_1' },
      { direction: 'debit', amount: 250, description: 'payout fee po_1' },
    ]);
    expect(ledger.entries()).toHaveLength(2);
    expect(ledger.balance('w1')).toBe(-2_750);
  });

  it('posts nothing for a fee payout through failure and retry until it is paid', () => {
    fund(10_000);
    const payouts = withFee(250);
    const id = requested(payouts, 2_500);
    expect(ledger.entries()).toEqual([]);
    const steps = [
      () => payouts.approve(id),
      () => payouts.startProcessing(id),
      () => payouts.markFailed(id),
      () => payouts.retry(id),
      () => payouts.approve(id),
      () => payouts.startProcessing(id),
    ];
    for (const step of steps) {
      expect(step()).toHaveProperty('ok', true);
      expect(ledger.entries()).toEqual([]);
    }
    expect(payouts.markPaid(id)).toHaveProperty('ok', true);
    expect(ledger.entries()).toHaveLength(2);
    expect(ledger.balance('w1')).toBe(-2_750);
  });

  it('posts only the payout debit when the fee is the default of 0', () => {
    fund(10_000);
    const payouts = withDefaults();
    const id = requested(payouts, 2_500);
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(ledger.entries()).toEqual([]);
    expect(payouts.markPaid(id)).toHaveProperty('ok', true);
    expect(ledger.entries()).toMatchObject([
      { account: 'w1', direction: 'debit', amount: 2_500, description: 'payout po_1' },
    ]);
    expect(ledger.balance('w1')).toBe(-2_500);
  });
});

describe('cancelling a payout with a fee', () => {
  it('returns amount plus fee to the wallet and posts nothing to the ledger', () => {
    fund(10_000);
    const payouts = withFee(250);
    const id = requested(payouts, 3_000);
    expect(balance()).toBe(6_750);
    payouts.approve(id);
    expect(payouts.cancel(id)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(balance()).toBe(10_000);
    expect(ledger.entries()).toEqual([]);
  });

  it('returns amount plus fee when a failed payout is cancelled', () => {
    fund(10_000);
    const payouts = withFee(250);
    const id = requested(payouts, 3_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markFailed(id);
    expect(balance()).toBe(6_750);
    expect(payouts.cancel(id)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(balance()).toBe(10_000);
    expect(ledger.entries()).toEqual([]);
  });
});

describe('payouts with the default fee of 0', () => {
  it('reserves just the amount and reports just the amount as requested', () => {
    fund(10_000);
    const payouts = withDefaults();
    expect(payouts.request('w1', 4_000)).toEqual({
      ok: true,
      value: {
        id: 'po_1',
        walletId: 'w1',
        amount: 4_000,
        fee: 0,
        status: 'pending',
        requestedAt,
        updatedAt: requestedAt,
      },
    });
    expect(balance()).toBe(6_000);
    expect(payouts.request('w1', 10_001)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS', requested: 10_001 },
    });
    expect(balance()).toBe(6_000);
  });

  it('keeps the same errors, refunds and ledger entries as without a fee', () => {
    fund(10_000);
    const payouts = withDefaults();
    expect(payouts.request('w1', 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
    });
    expect(payouts.request('missing', 500)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND' },
    });
    const cancelled = requested(payouts, 3_000);
    payouts.approve(cancelled);
    payouts.cancel(cancelled);
    expect(balance()).toBe(10_000);
    expect(ledger.entries()).toEqual([]);
    const paid = requested(payouts, 2_500);
    payouts.approve(paid);
    payouts.startProcessing(paid);
    payouts.markPaid(paid);
    expect(balance()).toBe(7_500);
    expect(ledger.entries()).toMatchObject([
      { account: 'w1', direction: 'debit', amount: 2_500, description: `payout ${paid}` },
    ]);
  });
});

describe('an invalid payout fee', () => {
  it('is refused with a RangeError naming payoutFee when the service is created', () => {
    for (const fee of [-50, 2.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => withFee(fee), `fee ${String(fee)}`).toThrow(RangeError);
      expect(() => withFee(fee), `fee ${String(fee)}`).toThrow(/payoutFee/);
    }
  });

  it('does not stop the service from being created with a fee of 0 or 250', () => {
    expect(() => withFee(0)).not.toThrow();
    expect(() => withFee(250)).not.toThrow();
  });
});
