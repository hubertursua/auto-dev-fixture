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

    const paidOut = (amount: number): string => {
      const id = requested(amount);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markPaid(id);
      return id;
    };

    let now: Date;

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it('returns the funds to the wallet, credits the ledger and keeps the payout paid', () => {
      const id = paidOut(2_500);
      expect(balance()).toBe(7_500);
      now = returnedAt;
      const expected = {
        id,
        walletId: 'w1',
        amount: 2_500,
        status: 'paid',
        requestedAt,
        updatedAt: returnedAt,
        returnedAt,
      };
      expect(payouts.markReturned(id)).toEqual({ ok: true, value: expected });
      expect(payouts.get(id)).toEqual(expected);
      expect(balance()).toBe(10_000);
      expect(ledger.entries('w1')).toMatchObject([
        { direction: 'debit', amount: 2_500, description: `payout ${id}` },
        { direction: 'credit', amount: 2_500, description: `payout ${id} returned` },
      ]);
      expect(ledger.balance('w1')).toBe(0);
    });

    it('returns a payout only once', () => {
      const id = paidOut(2_500);
      expect(payouts.markReturned(id).ok).toBe(true);
      expect(payouts.markReturned(id)).toEqual({
        ok: false,
        error: {
          code: 'NOT_RETURNABLE',
          message: `payout ${id} has already been returned (status paid)`,
          payoutId: id,
          status: 'paid',
        },
      });
      expect(balance()).toBe(10_000);
      expect(ledger.entries('w1')).toHaveLength(2);
    });

    it('rejects a payout that is not paid and moves no money', () => {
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

      const cases = [
        [pending, 'pending'],
        [approved, 'approved'],
        [processing, 'processing'],
        [failed, 'failed'],
        [cancelled, 'cancelled'],
      ] as const;
      const before = balance();
      for (const [id, status] of cases) {
        expect(payouts.markReturned(id)).toEqual({
          ok: false,
          error: {
            code: 'NOT_RETURNABLE',
            message: `payout ${id} is not paid (status ${status})`,
            payoutId: id,
            status,
          },
        });
        expect(payouts.get(id)?.status).toBe(status);
        expect(payouts.get(id)?.returnedAt).toBeUndefined();
      }
      expect(balance()).toBe(before);
      expect(ledger.entries()).toHaveLength(0);
    });

    it('reports an unknown payout', () => {
      expect(payouts.markReturned('po_404')).toEqual({
        ok: false,
        error: {
          code: 'PAYOUT_NOT_FOUND',
          message: 'payout po_404 does not exist',
          payoutId: 'po_404',
        },
      });
    });

    it('keeps the books balanced', () => {
      const returned = paidOut(2_500);
      paidOut(1_000);
      const open = requested(700);
      payouts.markReturned(returned);

      const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
      expect(payouts.listOpen().map((p) => p.id)).toEqual([open]);
      expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
      expect(balance()).toBe(8_300);
    });

    it('posts no ledger credit when the refund fails', () => {
      const brokenWallets: WalletStore = {
        ...wallets,
        deposit: (walletId) => ({
          ok: false,
          error: {
            code: 'WALLET_NOT_FOUND',
            message: `wallet ${walletId} does not exist`,
            walletId,
          },
        }),
      };
      payouts = createPayoutService({ wallets: brokenWallets, ledger, clock });
      const id = paidOut(2_500);
      expect(() => payouts.markReturned(id)).toThrow(`could not refund payout ${id}`);
      expect(ledger.entries('w1')).toHaveLength(1);
      expect(payouts.get(id)?.returnedAt).toBeUndefined();
    });

    it('does not let a returned payout be cancelled', () => {
      const id = paidOut(2_500);
      payouts.markReturned(id);
      expect(payouts.cancel(id)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
      });
      expect(balance()).toBe(10_000);
    });
  });
});
