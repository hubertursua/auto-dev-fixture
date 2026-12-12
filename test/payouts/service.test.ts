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

  describe('daily limit', () => {
    let now: Date;
    const movableClock = () => now;
    const limited = (payoutLimit: number | undefined): PayoutService =>
      createPayoutService({
        wallets,
        ledger,
        clock: movableClock,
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
      const unset = limited(undefined);
      expect(unset.request('w2', 10_000).ok).toBe(true);
    });

    it('accepts requests up to exactly the limit and refuses any more that day', () => {
      const service = limited(5_000);
      expect(service.request('w1', 3_000).ok).toBe(true);
      expect(service.request('w1', 2_000).ok).toBe(true);
      expect(service.request('w1', 100)).toEqual({
        ok: false,
        error: {
          code: 'PAYOUT_LIMIT_EXCEEDED',
          message:
            'wallet w1 has requested 5000 today; 100 more would exceed the daily limit of 5000',
          limit: 5_000,
          requested: 100,
          requestedToday: 5_000,
        },
      });
      expect(service.listOpen()).toHaveLength(2);
      expect(balance()).toBe(5_000);
    });

    it('refuses a single request one unit over the limit without reserving funds', () => {
      const service = limited(5_000);
      expect(service.request('w1', 5_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', limit: 5_000, requested: 5_001, requestedToday: 0 },
      });
      expect(service.listOpen()).toEqual([]);
      expect(balance()).toBe(10_000);
    });

    it('keeps a separate allowance for each wallet', () => {
      const service = limited(5_000);
      expect(service.request('w1', 5_000).ok).toBe(true);
      expect(service.request('w2', 5_000).ok).toBe(true);
      expect(service.request('w2', 100)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', requestedToday: 5_000 },
      });
    });

    it('starts a new allowance at midnight UTC', () => {
      const service = limited(5_000);
      now = new Date('2025-07-01T23:59:59.999Z');
      expect(service.request('w1', 5_000).ok).toBe(true);
      expect(service.request('w1', 100)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
      });
      now = new Date('2025-07-02T00:00:00.000Z');
      expect(service.request('w1', 5_000).ok).toBe(true);
    });

    it('gives back the allowance of a cancelled payout', () => {
      const service = limited(5_000);
      const id = service.request('w1', 5_000);
      if (!id.ok) throw new Error(id.error.message);
      expect(service.request('w1', 100).ok).toBe(false);
      service.cancel(id.value.id);
      expect(service.request('w1', 5_000).ok).toBe(true);
    });

    it('still counts paid and failed payouts', () => {
      const service = limited(5_000);
      const request = (amount: number): string => {
        const result = service.request('w1', amount);
        if (!result.ok) throw new Error(result.error.message);
        return result.value.id;
      };
      const paid = request(2_000);
      const failed = request(3_000);
      for (const id of [paid, failed]) {
        service.approve(id);
        service.startProcessing(id);
      }
      service.markPaid(paid);
      service.markFailed(failed);
      expect(service.request('w1', 100)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED', requestedToday: 5_000 },
      });
      expect(service.retry(failed).ok).toBe(true);
    });

    it('checks the limit before the wallet balance', () => {
      const service = limited(20_000);
      expect(service.request('w1', 20_001)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
      });
      expect(service.request('w1', 20_000)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS' },
      });
    });

    it('reports an unknown wallet rather than the limit', () => {
      expect(limited(5_000).request('missing', 6_000)).toMatchObject({
        ok: false,
        error: { code: 'WALLET_NOT_FOUND', walletId: 'missing' },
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
