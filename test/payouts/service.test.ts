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

  describe('markReturned', () => {
    const returnedAt = new Date('2025-07-03T09:30:00Z');
    let now: Date;

    const paid = (amount: number): string => {
      const id = requested(amount);
      payouts.approve(id);
      payouts.startProcessing(id);
      const result = payouts.markPaid(id);
      if (!result.ok) throw new Error(result.error.message);
      return id;
    };

    beforeEach(() => {
      now = requestedAt;
      ledger = createLedger({ clock: () => now });
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it('puts the money back in the wallet and credits the ledger, keeping the payout paid', () => {
      const id = paid(2_500);
      expect(balance()).toBe(7_500);
      now = returnedAt;
      expect(payouts.markReturned(id)).toEqual({
        ok: true,
        value: {
          id,
          walletId: 'w1',
          amount: 2_500,
          status: 'paid',
          requestedAt,
          updatedAt: returnedAt,
          returnedAt,
        },
      });
      expect(balance()).toBe(10_000);
      expect(ledger.entries('w1')).toMatchObject([
        { direction: 'debit', amount: 2_500, description: `payout ${id}` },
        { direction: 'credit', amount: 2_500, description: `return of payout ${id}` },
      ]);
      expect(ledger.balance('w1')).toBe(0);
      expect(payouts.get(id)).toMatchObject({ status: 'paid', returnedAt });
    });

    it('returns a payout only once', () => {
      const id = paid(2_500);
      payouts.markReturned(id);
      expect(payouts.markReturned(id)).toEqual({
        ok: false,
        error: {
          code: 'NOT_RETURNABLE',
          message: `cannot return payout ${id}: it was already returned`,
          payoutId: id,
          status: 'paid',
        },
      });
      expect(balance()).toBe(10_000);
      expect(ledger.entries('w1')).toHaveLength(2);
    });

    it('refuses a payout that is not paid and changes nothing', () => {
      const pending = requested(500);
      const approved = requested(500);
      payouts.approve(approved);
      const processing = requested(500);
      payouts.approve(processing);
      payouts.startProcessing(processing);
      const failed = requested(500);
      payouts.approve(failed);
      payouts.startProcessing(failed);
      payouts.markFailed(failed);
      const cancelled = requested(500);
      payouts.cancel(cancelled);
      const before = {
        balance: balance(),
        payouts: [pending, approved, processing, failed, cancelled].map((id) => payouts.get(id)),
      };

      for (const [id, status] of [
        [pending, 'pending'],
        [approved, 'approved'],
        [processing, 'processing'],
        [failed, 'failed'],
        [cancelled, 'cancelled'],
      ] as const) {
        expect(payouts.markReturned(id)).toEqual({
          ok: false,
          error: {
            code: 'NOT_RETURNABLE',
            message: `cannot return payout ${id}: it is ${status}`,
            payoutId: id,
            status,
          },
        });
      }
      expect(balance()).toBe(before.balance);
      expect(
        [pending, approved, processing, failed, cancelled].map((id) => payouts.get(id)),
      ).toEqual(before.payouts);
      expect(ledger.entries()).toHaveLength(0);
    });

    it('reports an unknown payout', () => {
      expect(payouts.markReturned('po_404')).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it('leaves a returned payout terminal and out of the open list', () => {
      const id = paid(2_500);
      payouts.markReturned(id);
      expect(payouts.cancel(id)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
      });
      expect(payouts.listOpen()).toEqual([]);
      expect(balance()).toBe(10_000);
    });

    it('keeps the books balanced', () => {
      const returned = paid(2_500);
      paid(1_000);
      const open = requested(700);
      payouts.markReturned(returned);
      const reserved = payouts
        .listOpen()
        .filter((p) => p.walletId === 'w1')
        .reduce((total, p) => total + p.amount, 0);
      expect(reserved).toBe(payouts.get(open)?.amount);
      const paidOut = -ledger.balance('w1');
      expect(balance() + reserved + paidOut).toBe(10_000);
    });
  });
});
