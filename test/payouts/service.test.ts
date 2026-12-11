import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const amendedAt = new Date('2025-07-02T09:30:00Z');
let now = requestedAt;
const clock = () => now;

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

  /** Deposited = wallet balance + reserved by open payouts + paid out per the ledger. */
  const expectBooksBalance = (deposited: number): void => {
    const reserved = payouts
      .listOpen()
      .filter((p) => p.walletId === 'w1')
      .reduce((total, p) => total + p.amount, 0);
    const paidOut = -ledger.balance('w1');
    expect(balance() + reserved + paidOut).toBe(deposited);
  };

  beforeEach(() => {
    now = requestedAt;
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
    expect(payouts.get(id)?.status).toBe('paid');
    expect(balance()).toBe(8_000);
    expectBooksBalance(10_000);
  });

  describe('amend', () => {
    it('raises a pending payout and reserves the difference', () => {
      const id = requested(4_000);
      now = amendedAt;
      expect(payouts.amend(id, 5_500)).toEqual({
        ok: true,
        value: {
          id,
          walletId: 'w1',
          amount: 5_500,
          status: 'pending',
          requestedAt,
          updatedAt: amendedAt,
        },
      });
      expect(payouts.get(id)?.amount).toBe(5_500);
      expect(balance()).toBe(4_500);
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

    it('allows a raise that uses the whole balance and rejects one unit more', () => {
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

    it('rejects invalid amounts', () => {
      const id = requested(4_000);
      for (const amount of [0, -100, 150.5, Number.NaN]) {
        expect(payouts.amend(id, amount)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_AMOUNT' },
        });
      }
      expect(payouts.get(id)?.amount).toBe(4_000);
    });

    it('uses the configured minimum', () => {
      const strict = createPayoutService({
        wallets,
        ledger,
        clock,
        config: withOverrides({ minPayoutAmount: 1_000 }),
      });
      const result = strict.request('w1', 2_000);
      if (!result.ok) throw new Error(result.error.message);
      expect(strict.amend(result.value.id, 999)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
      });
      expect(strict.amend(result.value.id, 1_000).ok).toBe(true);
    });

    it('reports an unknown payout', () => {
      expect(payouts.amend('po_404', 500)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it('rejects payouts that are not pending or approved', () => {
      const processing = requested(500);
      payouts.approve(processing);
      payouts.startProcessing(processing);
      const failed = requested(500);
      payouts.approve(failed);
      payouts.startProcessing(failed);
      payouts.markFailed(failed);
      const paid = requested(500);
      payouts.approve(paid);
      payouts.startProcessing(paid);
      payouts.markPaid(paid);
      const cancelled = requested(500);
      payouts.cancel(cancelled);

      const before = balance();
      for (const [id, status] of [
        [processing, 'processing'],
        [failed, 'failed'],
        [paid, 'paid'],
        [cancelled, 'cancelled'],
      ] as const) {
        expect(payouts.amend(id, 700)).toEqual({
          ok: false,
          error: {
            code: 'NOT_AMENDABLE',
            message: `cannot amend payout ${id} in status ${status}`,
            payoutId: id,
            status,
          },
        });
        expect(payouts.get(id)).toMatchObject({ amount: 500, status });
      }
      expect(balance()).toBe(before);
    });

    it('runs its checks in order', () => {
      const id = requested(4_000);
      payouts.approve(id);
      payouts.startProcessing(id);
      // invalid amount wins over everything else
      expect(payouts.amend('po_404', -1)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
      // below minimum wins over unknown payout
      expect(payouts.amend('po_404', 99)).toMatchObject({
        error: { code: 'BELOW_MINIMUM_PAYOUT' },
      });
      // not amendable wins over insufficient funds
      expect(payouts.amend(id, 1_000_000)).toMatchObject({ error: { code: 'NOT_AMENDABLE' } });
      // unknown payout is reported before its status is considered
      expect(payouts.amend('po_404', 1_000_000)).toMatchObject({
        error: { code: 'PAYOUT_NOT_FOUND' },
      });
    });

    it('pays the amended amount', () => {
      const id = requested(4_000);
      payouts.amend(id, 3_000);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markPaid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 3_000 }]);
      expect(balance()).toBe(7_000);
    });

    it('refunds the amended amount when cancelled', () => {
      const id = requested(4_000);
      payouts.amend(id, 6_000);
      expect(balance()).toBe(4_000);
      payouts.cancel(id);
      expect(balance()).toBe(10_000);
    });

    it('keeps the amended amount through a failure and retry', () => {
      const id = requested(4_000);
      payouts.approve(id);
      payouts.amend(id, 2_500);
      payouts.startProcessing(id);
      payouts.markFailed(id);
      payouts.retry(id);
      expect(payouts.get(id)?.amount).toBe(2_500);
      expect(balance()).toBe(7_500);
    });
  });

  it('keeps the books balanced through any sequence of calls', () => {
    const deposited = 10_000;
    const a = requested(3_000);
    const b = requested(2_000);
    const steps: (() => unknown)[] = [
      () => payouts.amend(a, 4_000),
      () => payouts.amend(b, 50_000),
      () => payouts.amend(b, 99),
      () => payouts.amend(b, 0),
      () => payouts.amend('po_404', 500),
      () => payouts.request('w1', 50_000),
      () => payouts.request('missing', 500),
      () => payouts.approve(a),
      () => payouts.amend(a, 1_500),
      () => payouts.startProcessing(a),
      () => payouts.amend(a, 2_000),
      () => payouts.markFailed(a),
      () => payouts.amend(a, 2_000),
      () => payouts.retry(a),
      () => payouts.amend(a, 2_200),
      () => payouts.approve(a),
      () => payouts.startProcessing(a),
      () => payouts.markPaid(a),
      () => payouts.cancel(a),
      () => payouts.amend(a, 500),
      () => payouts.markPaid(a),
      () => payouts.amend(b, 7_800),
      () => payouts.cancel(b),
      () => payouts.cancel(b),
      () => payouts.amend(b, 300),
      () => payouts.request('w1', 7_000),
      () => payouts.markPaid('po_3'),
    ];
    expectBooksBalance(deposited);
    for (const step of steps) {
      step();
      expectBooksBalance(deposited);
    }
    expect(ledger.balance('w1')).toBe(-2_200);
    expect(balance()).toBe(800);
  });
});
