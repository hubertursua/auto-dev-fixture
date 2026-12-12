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

  describe('daily payout limit', () => {
    let now: Date;
    const limited = (payoutLimit: number | undefined): PayoutService =>
      createPayoutService({
        wallets,
        ledger,
        clock: () => now,
        config: withOverrides({ payoutLimit }),
      });

    beforeEach(() => {
      now = new Date('2025-07-01T08:00:00Z');
      wallets.open('w2');
      wallets.deposit('w2', 10_000);
    });

    it('has no limit by default', () => {
      expect(payouts.request('w1', 6_000).ok).toBe(true);
      expect(payouts.request('w1', 4_000).ok).toBe(true);
      expect(balance()).toBe(0);
    });

    it('has no limit when the setting is cleared', () => {
      const service = limited(undefined);
      expect(service.request('w1', 6_000).ok).toBe(true);
      expect(service.request('w1', 4_000).ok).toBe(true);
    });

    it("refuses a payout that would take the wallet's day over the limit", () => {
      const service = limited(5_000);
      expect(service.request('w1', 3_000).ok).toBe(true);
      expect(service.request('w1', 2_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', limit: 5_000, requested: 2_001, used: 3_000 },
      });
      expect(balance()).toBe(7_000);
      expect(service.listOpen()).toHaveLength(1);
    });

    it('accepts a payout that reaches the limit exactly', () => {
      const service = limited(5_000);
      expect(service.request('w1', 3_000).ok).toBe(true);
      expect(service.request('w1', 2_000).ok).toBe(true);
      expect(service.request('w1', 100)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', used: 5_000 },
      });
    });

    it('refuses a single payout over the limit', () => {
      expect(limited(5_000).request('w1', 5_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', limit: 5_000, requested: 5_001, used: 0 },
      });
      expect(balance()).toBe(10_000);
    });

    it('does not count a refused payout', () => {
      const service = limited(5_000);
      expect(service.request('w1', 5_001).ok).toBe(false);
      expect(service.request('w1', 5_000).ok).toBe(true);
    });

    it('keeps a separate limit for each wallet', () => {
      const service = limited(5_000);
      expect(service.request('w1', 5_000).ok).toBe(true);
      expect(service.request('w2', 5_000).ok).toBe(true);
    });

    it('starts again at midnight UTC', () => {
      const service = limited(5_000);
      now = new Date('2025-07-01T23:59:59.999Z');
      expect(service.request('w1', 5_000).ok).toBe(true);
      expect(service.request('w1', 100).ok).toBe(false);
      now = new Date('2025-07-02T00:00:00.000Z');
      expect(service.request('w1', 5_000).ok).toBe(true);
    });

    it('frees the limit when a payout is cancelled, but not when it fails or is paid', () => {
      const service = limited(5_000);
      const cancelled = service.request('w1', 2_000);
      const failed = service.request('w1', 1_500);
      const paid = service.request('w1', 1_500);
      if (!cancelled.ok || !failed.ok || !paid.ok) throw new Error('setup failed');
      service.cancel(cancelled.value.id);
      for (const id of [failed.value.id, paid.value.id]) {
        service.approve(id);
        service.startProcessing(id);
      }
      service.markFailed(failed.value.id);
      service.markPaid(paid.value.id);
      expect(service.request('w1', 2_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', used: 3_000 },
      });
      expect(service.request('w1', 2_000).ok).toBe(true);
    });

    it('counts a payout on the day it was requested, not the day it last changed', () => {
      const service = limited(5_000);
      now = new Date('2025-07-01T12:00:00Z');
      const id = service.request('w1', 5_000);
      if (!id.ok) throw new Error(id.error.message);
      now = new Date('2025-07-02T12:00:00Z');
      service.approve(id.value.id);
      service.startProcessing(id.value.id);
      service.markFailed(id.value.id);
      expect(service.request('w1', 5_000).ok).toBe(true);
      expect(service.request('w1', 100)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', used: 5_000 },
      });
    });

    it('is not fooled by a clock that mutates the date it returns', () => {
      const shared = new Date('2025-07-01T12:00:00Z');
      const service = createPayoutService({
        wallets,
        ledger,
        clock: () => shared,
        config: withOverrides({ payoutLimit: 5_000 }),
      });
      expect(service.request('w1', 5_000).ok).toBe(true);
      shared.setTime(Date.parse('2025-07-02T12:00:00Z'));
      expect(service.request('w1', 5_000).ok).toBe(true);
    });

    it('lets a failed payout be retried when the day is already at the limit', () => {
      const service = limited(5_000);
      const id = service.request('w1', 5_000);
      if (!id.ok) throw new Error(id.error.message);
      service.approve(id.value.id);
      service.startProcessing(id.value.id);
      service.markFailed(id.value.id);
      expect(service.retry(id.value.id)).toMatchObject({ ok: true, value: { status: 'pending' } });
    });

    it('reports the minimum before the limit, and the limit before an unknown wallet', () => {
      expect(limited(50).request('w1', 99)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT' },
      });
      expect(limited(5_000).request('missing', 5_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
      });
    });

    it('reports the limit before the wallet balance', () => {
      expect(limited(20_000).request('w1', 20_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
      });
      expect(limited(20_000).request('w1', 10_001)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS' },
      });
    });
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
});
