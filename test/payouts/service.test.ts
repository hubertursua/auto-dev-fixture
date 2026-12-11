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
        settlesOn: '2025-07-02',
      },
    });
    expect(balance()).toBe(6_000);
  });

  describe('settlement date', () => {
    const settlesOn = (at: string, config = withOverrides()): string => {
      const service = createPayoutService({ wallets, ledger, clock: () => new Date(at), config });
      const result = service.request('w1', 100);
      if (!result.ok) throw new Error(result.error.message);
      return result.value.settlesOn;
    };

    it('settles the next business day when requested before the cutoff', () => {
      expect(settlesOn('2025-07-01T14:59:59.999Z')).toBe('2025-07-02'); // Tuesday
      expect(settlesOn('2025-07-01T00:00:00Z')).toBe('2025-07-02');
    });

    it('counts a request at or after the cutoff as made the next business day', () => {
      expect(settlesOn('2025-07-01T15:00:00Z')).toBe('2025-07-03');
      expect(settlesOn('2025-07-01T23:59:59Z')).toBe('2025-07-03');
    });

    it('rolls a late Friday or weekend request over to Monday', () => {
      expect(settlesOn('2025-07-04T14:00:00Z')).toBe('2025-07-07'); // Friday, before cutoff
      expect(settlesOn('2025-07-04T15:00:00Z')).toBe('2025-07-08'); // Friday, at cutoff
      expect(settlesOn('2025-07-05T09:00:00Z')).toBe('2025-07-08'); // Saturday
      expect(settlesOn('2025-07-06T09:00:00Z')).toBe('2025-07-08'); // Sunday
    });

    it('skips configured holidays', () => {
      const holidays = withOverrides({ holidays: ['2025-07-04', '2025-07-07'] });
      expect(settlesOn('2025-07-03T09:00:00Z', holidays)).toBe('2025-07-08'); // next day is a holiday
      expect(settlesOn('2025-07-04T09:00:00Z', holidays)).toBe('2025-07-09'); // requested on a holiday
    });

    it('uses the configured cutoff hour', () => {
      const early = withOverrides({ settlementCutoffHour: 9 });
      expect(settlesOn('2025-07-01T08:59:59Z', early)).toBe('2025-07-02');
      expect(settlesOn('2025-07-01T09:00:00Z', early)).toBe('2025-07-03');
    });

    it('keeps the settlement date through every later status change', () => {
      let now = new Date('2025-07-01T08:00:00Z');
      const service = createPayoutService({ wallets, ledger, clock: () => now });
      const created = service.request('w1', 1_000);
      if (!created.ok) throw new Error(created.error.message);
      const id = created.value.id;
      expect(created.value.settlesOn).toBe('2025-07-02');

      const steps = [
        () => service.approve(id),
        () => service.startProcessing(id),
        () => service.markFailed(id),
        () => service.retry(id),
        () => service.approve(id),
        () => service.startProcessing(id),
        () => service.markPaid(id),
      ];
      for (const step of steps) {
        now = new Date(now.getTime() + 24 * 60 * 60 * 1000); // a day later, after the cutoff
        expect(step()).toMatchObject({ ok: true, value: { settlesOn: '2025-07-02' } });
      }

      const cancelled = service.request('w1', 1_000);
      if (!cancelled.ok) throw new Error(cancelled.error.message);
      const expected = cancelled.value.settlesOn;
      now = new Date('2025-07-20T18:00:00Z');
      expect(service.cancel(cancelled.value.id)).toMatchObject({
        ok: true,
        value: { status: 'cancelled', settlesOn: expected },
      });
    });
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
});
