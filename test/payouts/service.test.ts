import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const clock = () => requestedAt;

describe('payout service', () => {
  let wallets: WalletStore;
  let ledger: Ledger;
  let payouts: PayoutService;

  const balance = (): number => {
    const wallet = wallets.get('w1');
    if (!wallet.ok) throw new Error(wallet.error.message);
    return wallet.value.balance;
  };

  const requested = (amount: number): string => {
    const result = payouts.request('w1', amount);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  };

  beforeEach(() => {
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock });
    payouts = createPayoutService({ wallets, ledger, clock });
  });

  it('reserves the amount from the wallet when requested', () => {
    expect(payouts.request('w1', 4_000)).toEqual({
      ok: true,
      value: {
        id: 'po_1',
        walletId: 'w1',
        amount: 4_000,
        status: 'pending',
        requestedAt,
        updatedAt: requestedAt,
      },
    });
    expect(balance()).toBe(6_000);
  });

  it('accepts the minimum amount and rejects one unit less', () => {
    expect(payouts.request('w1', 100).ok).toBe(true);
    expect(payouts.request('w1', 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
    });
  });

  it('uses the configured minimum', () => {
    const strict = createPayoutService({
      wallets,
      ledger,
      clock,
      config: withOverrides({ minPayoutAmount: 1_000 }),
    });
    expect(strict.request('w1', 999)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000 },
    });
    expect(strict.request('w1', 1_000).ok).toBe(true);
  });

  it('passes wallet errors through without creating a payout', () => {
    expect(payouts.request('w1', 10_001)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS' },
    });
    expect(payouts.request('missing', 500)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND' },
    });
    expect(payouts.listOpen()).toEqual([]);
    expect(balance()).toBe(10_000);
  });

  it('records a debit in the ledger once paid', () => {
    const id = requested(2_500);
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(ledger.entries()).toHaveLength(0);
    expect(payouts.markPaid(id)).toMatchObject({ ok: true, value: { status: 'paid' } });
    expect(ledger.entries('w1')).toMatchObject([
      { direction: 'debit', amount: 2_500, description: `payout ${id}` },
    ]);
    expect(balance()).toBe(7_500);
  });

  it('returns the reserved funds when cancelled', () => {
    const id = requested(3_000);
    payouts.approve(id);
    expect(payouts.cancel(id)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(balance()).toBe(10_000);
    expect(ledger.entries()).toHaveLength(0);
  });

  it('keeps funds reserved through a failure and retry', () => {
    const id = requested(1_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(payouts.markFailed(id)).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(payouts.retry(id)).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(balance()).toBe(9_000);
  });

  it('rejects a disallowed move and leaves the payout as it was', () => {
    const id = requested(1_000);
    expect(payouts.markPaid(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'pending', to: 'paid' },
    });
    expect(payouts.get(id)?.status).toBe('pending');
    expect(ledger.entries()).toHaveLength(0);
  });

  it('reports an unknown payout', () => {
    expect(payouts.approve('po_404')).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
    });
  });

  it('lists only payouts that are still open', () => {
    const paid = requested(500);
    const cancelled = requested(500);
    const open = requested(500);
    payouts.approve(paid);
    payouts.startProcessing(paid);
    payouts.markPaid(paid);
    payouts.cancel(cancelled);
    expect(payouts.listOpen().map((p) => p.id)).toEqual([open]);
  });

  it('does not cancel or refund a paid payout', () => {
    const id = requested(2_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(balance()).toBe(8_000);
    expect(payouts.get(id)?.status).toBe('paid');
  });

  describe('amend', () => {
    const later = new Date('2025-07-02T08:00:00Z');
    let now: Date;

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it.each([
      ['pending', 6_000, 4_000],
      ['pending', 1_000, 9_000],
      ['approved', 6_000, 4_000],
      ['approved', 1_000, 9_000],
    ])('changes a %s payout to %i', (status, amount, remaining) => {
      const id = requested(4_000);
      if (status === 'approved') payouts.approve(id);
      now = later;
      const expected = { id, walletId: 'w1', amount, status, requestedAt, updatedAt: later };
      expect(payouts.amend(id, amount)).toEqual({ ok: true, value: expected });
      expect(payouts.get(id)).toEqual(expected);
      expect(balance()).toBe(remaining);
    });

    it('accepts the current amount without moving money', () => {
      const id = requested(4_000);
      now = later;
      expect(payouts.amend(id, 4_000)).toMatchObject({
        ok: true,
        value: { amount: 4_000, updatedAt: later },
      });
      expect(balance()).toBe(6_000);
    });

    it('can raise by exactly the remaining balance, but not one unit more', () => {
      const id = requested(4_000);
      const before = payouts.get(id);
      now = later;
      expect(payouts.amend(id, 10_001)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS', available: 6_000, requested: 6_001 },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(6_000);
      expect(payouts.amend(id, 10_000).ok).toBe(true);
      expect(balance()).toBe(0);
    });

    it('checks the amount before looking up the payout', () => {
      expect(payouts.amend('po_404', 10.5)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expect(payouts.amend('po_404', 99)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
      });
      expect(payouts.amend('po_404', 500)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it.each(['processing', 'failed', 'paid', 'cancelled'])('refuses a %s payout', (status) => {
      const id = requested(4_000);
      if (status === 'cancelled') {
        payouts.cancel(id);
      } else {
        payouts.approve(id);
        payouts.startProcessing(id);
        if (status === 'failed') payouts.markFailed(id);
        if (status === 'paid') payouts.markPaid(id);
      }
      const before = payouts.get(id);
      const available = balance();
      // More than the wallet holds, so the status check must come first.
      expect(payouts.amend(id, 50_000)).toMatchObject({
        ok: false,
        error: { code: 'NOT_AMENDABLE', payoutId: id, status },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(available);
    });

    it('pays and refunds the amended amount', () => {
      const paid = requested(1_000);
      const cancelled = requested(1_000);
      payouts.amend(paid, 3_000);
      payouts.amend(cancelled, 2_000);
      payouts.approve(paid);
      payouts.startProcessing(paid);
      payouts.markPaid(paid);
      payouts.cancel(cancelled);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 3_000 }]);
      expect(balance()).toBe(7_000);
    });
  });

  it('keeps the books balanced through any sequence of calls', () => {
    let seed = 1;
    const random = (limit: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    const ids = ['po_404'];
    const pickId = (): string => ids[random(ids.length)] ?? 'po_404';
    const pickAmount = (): number => [0, 50, 100, 700, 2_500, 20_000][random(6)] ?? 0;
    const steps = [
      () => {
        const result = payouts.request('w1', pickAmount());
        if (result.ok) ids.push(result.value.id);
      },
      () => payouts.amend(pickId(), pickAmount()),
      () => payouts.approve(pickId()),
      () => payouts.startProcessing(pickId()),
      () => payouts.markPaid(pickId()),
      () => payouts.markFailed(pickId()),
      () => payouts.retry(pickId()),
      () => payouts.cancel(pickId()),
    ];

    for (let i = 0; i < 5_000; i++) {
      steps[random(steps.length)]?.();
      const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
      // `balance` is credits minus debits, so paid out is its negation.
      expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
    }
  });
});
