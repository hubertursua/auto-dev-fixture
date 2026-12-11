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

  it('does not refund a paid payout when asked to cancel it', () => {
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
  });

  describe('amend', () => {
    let now: Date;
    const later = new Date('2025-07-02T09:00:00Z');

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    const inStatus = (status: PayoutStatus): string => {
      const id = requested(4_000);
      if (status === 'pending') return id;
      if (status === 'cancelled') {
        payouts.cancel(id);
        return id;
      }
      payouts.approve(id);
      if (status === 'approved') return id;
      payouts.startProcessing(id);
      if (status === 'paid') payouts.markPaid(id);
      if (status === 'failed') payouts.markFailed(id);
      return id;
    };

    it.each(['pending', 'approved'] as const)('changes the amount of a %s payout', (status) => {
      const id = inStatus(status);
      now = later;
      const expected = {
        id,
        walletId: 'w1',
        amount: 5_000,
        status,
        requestedAt,
        updatedAt: later,
      };
      expect(payouts.amend(id, 5_000)).toEqual({ ok: true, value: expected });
      expect(payouts.get(id)).toEqual(expected);
      expect(balance()).toBe(5_000);
    });

    it('returns the difference when the amount is lowered', () => {
      const id = inStatus('pending');
      expect(payouts.amend(id, 1_000).ok).toBe(true);
      expect(balance()).toBe(9_000);
    });

    it('accepts the same amount without moving money', () => {
      const id = inStatus('pending');
      now = later;
      expect(payouts.amend(id, 4_000)).toMatchObject({
        ok: true,
        value: { amount: 4_000, updatedAt: later },
      });
      expect(balance()).toBe(6_000);
    });

    it('needs only the difference to be available for a raise', () => {
      const id = inStatus('pending');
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

    it.each(['processing', 'paid', 'failed', 'cancelled'] as const)(
      'refuses a %s payout',
      (status) => {
        const id = inStatus(status);
        const before = payouts.get(id);
        const balanceBefore = balance();
        now = later;
        // More than the wallet holds: the status is checked before the funds.
        expect(payouts.amend(id, 20_000)).toMatchObject({
          ok: false,
          error: { code: 'NOT_AMENDABLE', payoutId: id, status },
        });
        expect(payouts.get(id)).toBe(before);
        expect(balance()).toBe(balanceBefore);
      },
    );

    it('checks the amount before looking up the payout', () => {
      expect(payouts.amend('po_404', 1.5)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT', amount: 1.5 },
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

    it('cancels and pays the amended amount', () => {
      const cancelled = inStatus('pending');
      payouts.amend(cancelled, 1_000);
      payouts.cancel(cancelled);
      expect(balance()).toBe(10_000);

      const paid = inStatus('approved');
      payouts.amend(paid, 2_500);
      payouts.startProcessing(paid);
      payouts.markPaid(paid);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);
    });
  });

  it('keeps the books balanced after every call in a mixed sequence', () => {
    const ids = ['po_1', 'po_2', 'po_3', 'po_404'];
    const amounts = [0, 99, 100, 3_000, 7_000, 20_000];
    const calls: (() => unknown)[] = [
      ...amounts.map((amount) => () => payouts.request('w1', amount)),
      ...ids.flatMap((id) => [
        ...amounts.map((amount) => () => payouts.amend(id, amount)),
        () => payouts.approve(id),
        () => payouts.startProcessing(id),
        () => payouts.markPaid(id),
        () => payouts.markFailed(id),
        () => payouts.retry(id),
        () => payouts.cancel(id),
      ]),
    ];
    // A fixed linear congruential generator, so a failure can be reproduced.
    let seed = 1;
    const callAtRandom = (): void => {
      seed = (seed * 48_271) % 2_147_483_647;
      calls[seed % calls.length]?.();
    };

    for (let run = 0; run < 200; run += 1) {
      wallets = createWalletStore();
      wallets.open('w1');
      wallets.deposit('w1', 10_000);
      ledger = createLedger({ clock });
      payouts = createPayoutService({ wallets, ledger, clock });
      for (let step = 0; step < 100; step += 1) {
        callAtRandom();
        const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
        // The ledger balance is credits minus debits, so paid-out money is its negation.
        expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
      }
    }
  });
});
