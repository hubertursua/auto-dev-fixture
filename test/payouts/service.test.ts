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
    const later = new Date('2025-07-02T09:00:00Z');
    let now: Date;

    const reach: Readonly<Record<PayoutStatus, (id: string) => void>> = {
      pending: () => undefined,
      approved: (id) => {
        payouts.approve(id);
      },
      processing: (id) => {
        reach.approved(id);
        payouts.startProcessing(id);
      },
      paid: (id) => {
        reach.processing(id);
        payouts.markPaid(id);
      },
      failed: (id) => {
        reach.processing(id);
        payouts.markFailed(id);
      },
      cancelled: (id) => {
        payouts.cancel(id);
      },
    };

    /** Deposits must equal balance + open reservations + what the ledger shows as paid out. */
    const expectBalancedBooks = (): void => {
      const reserved = payouts.listOpen().reduce((total, p) => total + p.amount, 0);
      expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
    };

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it.each(['pending', 'approved'] as const)('amends a %s payout', (status) => {
      const id = requested(4_000);
      reach[status](id);
      now = later;
      const result = payouts.amend(id, 5_000);
      expect(result).toEqual({
        ok: true,
        value: { id, walletId: 'w1', amount: 5_000, status, requestedAt, updatedAt: later },
      });
      expect(payouts.get(id)).toEqual(result.ok ? result.value : undefined);
      expect(balance()).toBe(5_000);
      expectBalancedBooks();
    });

    it('returns the difference when lowered', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 1_000).ok).toBe(true);
      expect(balance()).toBe(9_000);
      expectBalancedBooks();
    });

    it('can raise to use the whole wallet', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 10_000).ok).toBe(true);
      expect(balance()).toBe(0);
      expectBalancedBooks();
    });

    it('accepts an unchanged amount without moving money', () => {
      const id = requested(10_000);
      now = later;
      expect(payouts.amend(id, 10_000)).toMatchObject({
        ok: true,
        value: { amount: 10_000, updatedAt: later },
      });
      expect(balance()).toBe(0);
      expectBalancedBooks();
    });

    it('reports the wallet shortfall on a raise it cannot cover', () => {
      const id = requested(4_000);
      const before = payouts.get(id);
      now = later;
      expect(payouts.amend(id, 10_001)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS', available: 6_000, requested: 6_001 },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(6_000);
      expectBalancedBooks();
    });

    it.each(['processing', 'paid', 'failed', 'cancelled'] as const)(
      'refuses a %s payout',
      (status) => {
        const id = requested(4_000);
        reach[status](id);
        const before = payouts.get(id);
        const held = balance();
        const entries = ledger.entries();
        now = later;
        // Too large for the wallet, so this also checks that status is checked first.
        expect(payouts.amend(id, 50_000)).toMatchObject({
          ok: false,
          error: { code: 'NOT_AMENDABLE', payoutId: id, status },
        });
        expect(payouts.get(id)).toBe(before);
        expect(balance()).toBe(held);
        expect(ledger.entries()).toEqual(entries);
        expectBalancedBooks();
      },
    );

    it('checks the amount, then the minimum, then the id', () => {
      expect(payouts.amend('po_404', 0)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expect(payouts.amend('po_404', 99)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
      });
      expect(payouts.amend('po_404', 100)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it('applies the configured minimum', () => {
      const strict = createPayoutService({
        wallets,
        ledger,
        config: withOverrides({ minPayoutAmount: 1_000 }),
      });
      const made = strict.request('w1', 2_000);
      if (!made.ok) throw new Error(made.error.message);
      expect(strict.amend(made.value.id, 999)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000 },
      });
      expect(strict.amend(made.value.id, 1_000).ok).toBe(true);
    });

    it('pays the amended amount', () => {
      const id = requested(4_000);
      payouts.amend(id, 2_500);
      reach.paid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);
      expectBalancedBooks();
    });

    it('refunds the amended amount, including after a failure and retry', () => {
      const id = requested(1_000);
      reach.failed(id);
      payouts.retry(id);
      expect(payouts.amend(id, 3_000).ok).toBe(true);
      expectBalancedBooks();
      expect(payouts.cancel(id).ok).toBe(true);
      expect(balance()).toBe(10_000);
      expectBalancedBooks();
    });
  });
});
