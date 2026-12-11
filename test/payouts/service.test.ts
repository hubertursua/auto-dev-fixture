import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import type { PayoutStatus } from '../../src/payouts/status.js';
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

  it('does not cancel a paid payout or refund it', () => {
    const id = requested(2_500);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(payouts.get(id)?.status).toBe('paid');
    expect(balance()).toBe(7_500);
    expect(ledger.balance('w1')).toBe(-2_500);
  });

  describe('amend', () => {
    const later = new Date('2025-07-02T08:00:00Z');
    let now: Date;

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    /** Moves a new payout of 4,000 into `status`. */
    const inStatus = (status: PayoutStatus): string => {
      const id = requested(4_000);
      if (status === 'cancelled') payouts.cancel(id);
      if (status === 'pending' || status === 'cancelled') return id;
      payouts.approve(id);
      if (status === 'approved') return id;
      payouts.startProcessing(id);
      if (status === 'paid') payouts.markPaid(id);
      if (status === 'failed') payouts.markFailed(id);
      return id;
    };

    it.each(['pending', 'approved'] as const)('raises and lowers a %s payout', (status) => {
      const id = inStatus(status);
      now = later;
      const raised = { id, walletId: 'w1', amount: 5_000, status, requestedAt, updatedAt: later };
      expect(payouts.amend(id, 5_000)).toEqual({ ok: true, value: raised });
      expect(payouts.get(id)).toEqual(raised);
      expect(balance()).toBe(5_000);
      expect(payouts.amend(id, 1_000)).toMatchObject({ ok: true, value: { amount: 1_000 } });
      expect(balance()).toBe(9_000);
      expect(ledger.entries()).toHaveLength(0);
    });

    it('accepts the current amount, moving no money', () => {
      const id = requested(4_000);
      now = later;
      expect(payouts.amend(id, 4_000)).toMatchObject({ ok: true, value: { updatedAt: later } });
      expect(balance()).toBe(6_000);
    });

    it('only needs the wallet to cover the difference', () => {
      const id = requested(6_000);
      expect(payouts.amend(id, 10_000).ok).toBe(true);
      expect(balance()).toBe(0);
    });

    it('accepts the configured minimum', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 100).ok).toBe(true);
      expect(balance()).toBe(9_900);
    });

    it('reports the wallet shortfall and changes nothing', () => {
      const id = requested(4_000);
      const before = payouts.get(id);
      now = later;
      expect(payouts.amend(id, 10_001)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS', available: 6_000, requested: 6_001 },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(6_000);
    });

    it.each(['processing', 'paid', 'failed', 'cancelled'] as const)(
      'refuses to amend a %s payout',
      (status) => {
        const id = inStatus(status);
        const before = payouts.get(id);
        const held = balance();
        const entries = ledger.entries();
        now = later;
        // More than the wallet holds, so the status check must come first.
        expect(payouts.amend(id, 50_000)).toMatchObject({
          ok: false,
          error: { code: 'NOT_AMENDABLE', payoutId: id, status },
        });
        expect(payouts.get(id)).toBe(before);
        expect(balance()).toBe(held);
        expect(ledger.entries()).toEqual(entries);
      },
    );

    it('checks the amount, then the minimum, then the payout', () => {
      const id = inStatus('paid');
      expect(payouts.amend('po_404', 0)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
      expect(payouts.amend(id, 1.5)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
      expect(payouts.amend('po_404', 99)).toMatchObject({
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
      });
      expect(payouts.amend(id, 99)).toMatchObject({ error: { code: 'BELOW_MINIMUM_PAYOUT' } });
      expect(payouts.amend('po_404', 500)).toMatchObject({
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it('pays and refunds the amended amount', () => {
      const paid = inStatus('pending');
      payouts.amend(paid, 2_000);
      payouts.approve(paid);
      payouts.startProcessing(paid);
      payouts.markFailed(paid);
      payouts.retry(paid);
      payouts.amend(paid, 2_500);
      payouts.approve(paid);
      payouts.startProcessing(paid);
      payouts.markPaid(paid);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);

      const cancelled = inStatus('approved');
      payouts.amend(cancelled, 7_000);
      payouts.cancel(cancelled);
      expect(balance()).toBe(7_500);
    });
  });

  it('keeps the books balanced through any sequence of calls', () => {
    const operations = [
      (id: string) => payouts.approve(id),
      (id: string) => payouts.startProcessing(id),
      (id: string) => payouts.markPaid(id),
      (id: string) => payouts.markFailed(id),
      (id: string) => payouts.retry(id),
      (id: string) => payouts.cancel(id),
      (id: string) => payouts.amend(id, 100),
      (id: string) => payouts.amend(id, 300),
      (id: string) => payouts.amend(id, 50_000),
      () => payouts.request('w1', 200),
    ];
    // A seeded generator, so a failure can be reproduced.
    let seed = 1;
    const pick = (count: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % count;
    };
    let latest = requested(100);

    for (let step = 0; step < 2_000; step++) {
      const open = payouts.listOpen();
      // Mostly act on an open payout, sometimes on the newest one, which may be closed.
      const id = open[pick(open.length + 1)]?.id ?? latest;
      const result = operations[pick(operations.length)]?.(id);
      if (result?.ok) latest = result.value.id;
      const reserved = payouts.listOpen().reduce((total, p) => total + p.amount, 0);
      expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
    }
  });
});
