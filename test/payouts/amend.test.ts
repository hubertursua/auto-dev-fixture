import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import type { Payout } from '../../src/payouts/status.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const amendedAt = new Date('2025-07-01T09:30:00Z');

describe('amending a payout', () => {
  let now: Date;
  let wallets: WalletStore;
  let ledger: Ledger;
  let payouts: PayoutService;

  const clock = () => now;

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

  const inStatus = (status: Payout['status']): string => {
    const id = requested(1_000);
    const steps: Record<Payout['status'], (() => unknown)[]> = {
      pending: [],
      approved: [() => payouts.approve(id)],
      processing: [() => payouts.approve(id), () => payouts.startProcessing(id)],
      failed: [
        () => payouts.approve(id),
        () => payouts.startProcessing(id),
        () => payouts.markFailed(id),
      ],
      paid: [
        () => payouts.approve(id),
        () => payouts.startProcessing(id),
        () => payouts.markPaid(id),
      ],
      cancelled: [() => payouts.cancel(id)],
    };
    for (const step of steps[status]) step();
    expect(payouts.get(id)?.status).toBe(status);
    return id;
  };

  beforeEach(() => {
    now = requestedAt;
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock });
    payouts = createPayoutService({ wallets, ledger, clock });
  });

  it('raises a pending payout and reserves the difference', () => {
    const id = requested(4_000);
    now = amendedAt;
    expect(payouts.amend(id, 5_000)).toEqual({
      ok: true,
      value: {
        id,
        walletId: 'w1',
        amount: 5_000,
        status: 'pending',
        requestedAt,
        updatedAt: amendedAt,
      },
    });
    expect(balance()).toBe(5_000);
    expect(payouts.get(id)?.amount).toBe(5_000);
  });

  it('lowers an approved payout and returns the difference', () => {
    const id = requested(4_000);
    payouts.approve(id);
    now = amendedAt;
    expect(payouts.amend(id, 1_000)).toMatchObject({
      ok: true,
      value: { id, amount: 1_000, status: 'approved', requestedAt, updatedAt: amendedAt },
    });
    expect(balance()).toBe(9_000);
  });

  it('accepts the same amount without touching the wallet', () => {
    const id = requested(4_000);
    now = amendedAt;
    expect(payouts.amend(id, 4_000)).toMatchObject({
      ok: true,
      value: { amount: 4_000, updatedAt: amendedAt },
    });
    expect(balance()).toBe(6_000);
  });

  it('allows a raise the wallet covers exactly, but not one unit more', () => {
    const id = requested(4_000);
    expect(payouts.amend(id, 10_001)).toEqual({
      ok: false,
      error: {
        code: 'INSUFFICIENT_FUNDS',
        message: 'wallet w1 has 6000 available, 6001 requested',
        available: 6_000,
        requested: 6_001,
      },
    });
    expect(payouts.get(id)?.amount).toBe(4_000);
    expect(balance()).toBe(6_000);
    expect(payouts.amend(id, 10_000).ok).toBe(true);
    expect(balance()).toBe(0);
  });

  it.each([0, -100, 150.5, Number.NaN])('rejects an invalid amount (%s)', (amount) => {
    const id = requested(4_000);
    expect(payouts.amend(id, amount)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_AMOUNT' },
    });
    expect(payouts.get(id)?.amount).toBe(4_000);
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
    const id = created.value.id;
    expect(strict.amend(id, 999)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
    });
    expect(strict.amend(id, 1_000).ok).toBe(true);
    expect(balance()).toBe(9_000);
  });

  it('reports an unknown payout', () => {
    expect(payouts.amend('po_404', 500)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
    });
  });

  it.each(['processing', 'failed', 'paid', 'cancelled'] as const)(
    'refuses to amend a %s payout',
    (status) => {
      const id = inStatus(status);
      const before = payouts.get(id);
      const walletBefore = balance();
      now = amendedAt;
      expect(payouts.amend(id, 2_000)).toMatchObject({
        ok: false,
        error: { code: 'NOT_AMENDABLE', payoutId: id, status },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(walletBefore);
    },
  );

  it('checks in order: amount, minimum, payout, status, funds', () => {
    const paid = inStatus('paid');
    const pending = requested(1_000);
    expect(payouts.amend('po_404', 0)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
    expect(payouts.amend('po_404', 99)).toMatchObject({
      error: { code: 'BELOW_MINIMUM_PAYOUT' },
    });
    expect(payouts.amend('po_404', 1_000_000)).toMatchObject({
      error: { code: 'PAYOUT_NOT_FOUND' },
    });
    expect(payouts.amend(paid, 1_000_000)).toMatchObject({ error: { code: 'NOT_AMENDABLE' } });
    expect(payouts.amend(pending, 1_000_000)).toMatchObject({
      error: { code: 'INSUFFICIENT_FUNDS' },
    });
  });

  it('pays the amended amount', () => {
    const id = requested(4_000);
    payouts.amend(id, 2_500);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
    expect(balance()).toBe(7_500);
  });

  it('refunds the amended amount when cancelled', () => {
    const id = requested(4_000);
    payouts.approve(id);
    payouts.amend(id, 6_000);
    expect(balance()).toBe(4_000);
    payouts.cancel(id);
    expect(balance()).toBe(10_000);
  });

  it('keeps the amended amount reserved through a failure and retry', () => {
    const id = requested(4_000);
    payouts.amend(id, 3_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markFailed(id);
    payouts.retry(id);
    expect(payouts.get(id)).toMatchObject({ status: 'pending', amount: 3_000 });
    expect(payouts.amend(id, 3_500).ok).toBe(true);
    expect(balance()).toBe(6_500);
  });
});
