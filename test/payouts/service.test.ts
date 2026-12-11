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

  it('does not cancel or refund a paid payout', () => {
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
    expect(ledger.balance('w1')).toBe(-2_000);
  });

  describe('amend', () => {
    const later = new Date('2025-07-02T09:00:00Z');
    let now: Date;

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it('reserves the difference when raised', () => {
      const id = requested(1_000);
      now = later;
      const expected = {
        id,
        walletId: 'w1',
        amount: 2_500,
        status: 'pending',
        requestedAt,
        updatedAt: later,
      };
      expect(payouts.amend(id, 2_500)).toEqual({ ok: true, value: expected });
      expect(payouts.get(id)).toEqual(expected);
      expect(balance()).toBe(7_500);
    });

    it('returns the difference when an approved payout is lowered', () => {
      const id = requested(3_000);
      payouts.approve(id);
      expect(payouts.amend(id, 100)).toMatchObject({
        ok: true,
        value: { amount: 100, status: 'approved' },
      });
      expect(balance()).toBe(9_900);
    });

    it('only touches updatedAt when the amount is unchanged', () => {
      const id = requested(1_000);
      now = later;
      expect(payouts.amend(id, 1_000)).toMatchObject({
        ok: true,
        value: { amount: 1_000, updatedAt: later },
      });
      expect(balance()).toBe(9_000);
    });

    it('can raise by exactly the available balance', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 10_000).ok).toBe(true);
      expect(balance()).toBe(0);
    });

    it('changes nothing when the wallet cannot cover a raise', () => {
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

    it.each([
      [0, 'INVALID_AMOUNT'],
      [150.5, 'INVALID_AMOUNT'],
      [99, 'BELOW_MINIMUM_PAYOUT'],
    ])('rejects %s with %s before looking up the payout', (amount, code) => {
      const id = requested(1_000);
      const before = payouts.get(id);
      expect(payouts.amend(id, amount)).toMatchObject({ ok: false, error: { code } });
      expect(payouts.amend('po_404', amount)).toMatchObject({ ok: false, error: { code } });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(9_000);
    });

    it('reports an unknown payout', () => {
      expect(payouts.amend('po_404', 500)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it.each([
      ['processing', []],
      ['paid', ['markPaid']],
      ['failed', ['markFailed']],
      ['cancelled', ['markFailed', 'cancel']],
    ] as const)('rejects a %s payout', (status, steps) => {
      const id = requested(1_000);
      payouts.approve(id);
      payouts.startProcessing(id);
      for (const step of steps) payouts[step](id);
      const before = payouts.get(id);
      const available = balance();
      // An uncoverable raise: the status check comes before the funds check.
      expect(payouts.amend(id, 50_000)).toMatchObject({
        ok: false,
        error: { code: 'NOT_AMENDABLE', payoutId: id, status },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(available);
    });

    it('uses the amended amount when paid', () => {
      const id = requested(1_000);
      payouts.amend(id, 2_500);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markPaid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);
    });

    it('refunds the amended amount when cancelled after a failure and retry', () => {
      const id = requested(3_000);
      payouts.amend(id, 1_200);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markFailed(id);
      expect(payouts.retry(id)).toMatchObject({ ok: true, value: { amount: 1_200 } });
      payouts.cancel(id);
      expect(balance()).toBe(10_000);
    });
  });

  it('moves no money when the clock throws', () => {
    let broken = false;
    payouts = createPayoutService({
      wallets,
      ledger,
      clock: () => {
        if (broken) throw new Error('no clock');
        return requestedAt;
      },
    });
    const id = requested(1_000);
    broken = true;
    expect(() => payouts.request('w1', 500)).toThrow('no clock');
    expect(() => payouts.amend(id, 2_000)).toThrow('no clock');
    expect(() => payouts.cancel(id)).toThrow('no clock');
    expect(payouts.get(id)).toMatchObject({ amount: 1_000, status: 'pending' });
    expect(balance()).toBe(9_000);
  });

  it('keeps the books balanced after every call in a long mixed sequence', () => {
    // Small seeded generator, so a failure reproduces.
    let seed = 1;
    const pick = (bound: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % bound;
    };
    const steps = [
      'approve',
      'startProcessing',
      'markPaid',
      'markFailed',
      'retry',
      'cancel',
    ] as const;
    const ids: string[] = ['po_404'];
    for (let call = 0; call < 3_000; call += 1) {
      const action = pick(steps.length + 2);
      const id = ids[pick(ids.length)] ?? 'po_404';
      const step = steps[action];
      if (step !== undefined) {
        payouts[step](id);
      } else if (action === steps.length) {
        const result = payouts.request('w1', pick(3_000));
        if (result.ok) ids.push(result.value.id);
      } else {
        payouts.amend(id, pick(3_000));
      }
      const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
      // ledger.balance is credits minus debits, so paid out is its negation.
      expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
    }
  });
});
