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

  describe('amend', () => {
    const amendedAt = new Date('2025-07-02T09:30:00Z');
    let now: Date;
    let timed: PayoutService;

    const create = (amount: number): string => {
      const result = timed.request('w1', amount);
      if (!result.ok) throw new Error(result.error.message);
      return result.value.id;
    };

    beforeEach(() => {
      now = requestedAt;
      timed = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it('raises a pending payout and reserves the difference', () => {
      const id = create(2_000);
      now = amendedAt;
      expect(timed.amend(id, 3_500)).toEqual({
        ok: true,
        value: {
          id,
          walletId: 'w1',
          amount: 3_500,
          status: 'pending',
          requestedAt,
          updatedAt: amendedAt,
        },
      });
      expect(balance()).toBe(6_500);
      expect(timed.get(id)?.amount).toBe(3_500);
    });

    it('lowers an approved payout and returns the difference', () => {
      const id = create(2_000);
      timed.approve(id);
      now = amendedAt;
      expect(timed.amend(id, 500)).toMatchObject({
        ok: true,
        value: { id, amount: 500, status: 'approved', requestedAt, updatedAt: amendedAt },
      });
      expect(balance()).toBe(9_500);
    });

    it('accepts the same amount without touching the wallet', () => {
      const id = create(2_000);
      expect(timed.amend(id, 2_000)).toMatchObject({ ok: true, value: { amount: 2_000 } });
      expect(balance()).toBe(8_000);
    });

    it('uses the amended amount when paid', () => {
      const id = create(2_000);
      timed.amend(id, 1_200);
      timed.approve(id);
      timed.startProcessing(id);
      timed.markPaid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 1_200 }]);
      expect(balance()).toBe(8_800);
    });

    it('uses the amended amount when cancelled', () => {
      const id = create(2_000);
      timed.amend(id, 4_000);
      timed.cancel(id);
      expect(balance()).toBe(10_000);
    });

    it('rejects an invalid amount', () => {
      const id = create(2_000);
      for (const amount of [0, -5, 1.5, Number.NaN]) {
        expect(timed.amend(id, amount)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_AMOUNT' },
        });
      }
      expect(timed.get(id)?.amount).toBe(2_000);
      expect(balance()).toBe(8_000);
    });

    it('rejects an amount under the configured minimum', () => {
      const strict = createPayoutService({
        wallets,
        ledger,
        clock,
        config: withOverrides({ minPayoutAmount: 1_000 }),
      });
      const created = strict.request('w1', 2_000);
      if (!created.ok) throw new Error(created.error.message);
      expect(strict.amend(created.value.id, 999)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
      });
      expect(balance()).toBe(8_000);
      expect(strict.amend(created.value.id, 1_000).ok).toBe(true);
    });

    it('reports an unknown payout', () => {
      expect(timed.amend('po_404', 500)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it.each(['processing', 'failed', 'paid', 'cancelled'] as const)(
      'refuses to amend a %s payout',
      (status) => {
        const id = create(2_000);
        if (status === 'cancelled') {
          timed.cancel(id);
        } else {
          timed.approve(id);
          timed.startProcessing(id);
          if (status === 'failed') timed.markFailed(id);
          if (status === 'paid') timed.markPaid(id);
        }
        const before = balance();
        expect(timed.amend(id, 3_000)).toMatchObject({
          ok: false,
          error: { code: 'NOT_AMENDABLE', payoutId: id, status },
        });
        expect(timed.get(id)).toMatchObject({ amount: 2_000, status });
        expect(balance()).toBe(before);
      },
    );

    it('passes through the wallet error when a raise cannot be covered', () => {
      const id = create(2_000);
      expect(timed.amend(id, 10_001)).toEqual({
        ok: false,
        error: {
          code: 'INSUFFICIENT_FUNDS',
          message: 'wallet w1 has 8000 available, 8001 requested',
          available: 8_000,
          requested: 8_001,
        },
      });
      expect(timed.get(id)?.amount).toBe(2_000);
      expect(balance()).toBe(8_000);
      expect(timed.amend(id, 10_000).ok).toBe(true);
      expect(balance()).toBe(0);
    });

    it('runs the checks in order: amount, minimum, payout, status, funds', () => {
      const id = create(2_000);
      timed.cancel(id);
      expect(timed.amend('po_404', 0)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
      expect(timed.amend('po_404', 50)).toMatchObject({
        error: { code: 'BELOW_MINIMUM_PAYOUT' },
      });
      expect(timed.amend(id, 50_000)).toMatchObject({ error: { code: 'NOT_AMENDABLE' } });
    });
  });
});
