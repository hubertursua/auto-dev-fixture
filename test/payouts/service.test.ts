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

  it('refuses to cancel a paid payout, so the money is not returned twice', () => {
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
    expect(ledger.entries()).toHaveLength(1);
  });

  describe('amend', () => {
    const later = new Date('2025-07-02T08:00:00Z');
    let now: Date;

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    // The calls that take a fresh request to each status.
    const paths = {
      pending: [],
      approved: ['approve'],
      processing: ['approve', 'startProcessing'],
      paid: ['approve', 'startProcessing', 'markPaid'],
      failed: ['approve', 'startProcessing', 'markFailed'],
      cancelled: ['cancel'],
    } as const;

    const inStatus = (status: keyof typeof paths, amount: number): string => {
      const id = requested(amount);
      for (const step of paths[status]) payouts[step](id);
      expect(payouts.get(id)?.status).toBe(status);
      return id;
    };

    it.each(['pending', 'approved'] as const)('raises and lowers a %s payout', (status) => {
      const id = inStatus(status, 4_000);
      now = later;
      expect(payouts.amend(id, 6_000)).toEqual({
        ok: true,
        value: { id, walletId: 'w1', amount: 6_000, status, requestedAt, updatedAt: later },
      });
      expect(balance()).toBe(4_000);
      expect(payouts.amend(id, 1_000)).toMatchObject({ ok: true, value: { amount: 1_000 } });
      expect(balance()).toBe(9_000);
      expect(payouts.get(id)?.amount).toBe(1_000);
    });

    it('succeeds without moving money when the amount is unchanged', () => {
      const id = requested(4_000);
      now = later;
      expect(payouts.amend(id, 4_000)).toMatchObject({
        ok: true,
        value: { amount: 4_000, updatedAt: later },
      });
      expect(balance()).toBe(6_000);
    });

    it('can raise by exactly the available balance but not one unit more', () => {
      const id = requested(4_000);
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
      'refuses to amend a %s payout',
      (status) => {
        const id = inStatus(status, 4_000);
        const before = payouts.get(id);
        const available = balance();
        const entries = ledger.entries();
        expect(payouts.amend(id, 50_000)).toMatchObject({
          ok: false,
          error: { code: 'NOT_AMENDABLE', payoutId: id, status },
        });
        expect(payouts.get(id)).toBe(before);
        expect(balance()).toBe(available);
        expect(ledger.entries()).toEqual(entries);
      },
    );

    it('checks the amount, then the minimum, then the payout', () => {
      const id = inStatus('processing', 4_000);
      for (const target of [id, 'po_404']) {
        expect(payouts.amend(target, 0)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
        expect(payouts.amend(target, 100.5)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
        expect(payouts.amend(target, 99)).toMatchObject({
          error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
        });
      }
      expect(payouts.amend('po_404', 500)).toMatchObject({
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
      expect(balance()).toBe(6_000);
    });

    it('uses the configured minimum', () => {
      const strict = createPayoutService({
        wallets,
        ledger,
        clock,
        config: withOverrides({ minPayoutAmount: 1_000 }),
      });
      expect(strict.request('w1', 2_000).ok).toBe(true);
      expect(strict.amend('po_1', 999)).toMatchObject({
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000 },
      });
      expect(strict.amend('po_1', 1_000).ok).toBe(true);
    });

    it('pays out the amended amount', () => {
      const id = requested(4_000);
      payouts.amend(id, 2_500);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markPaid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);
    });

    it('returns the amended amount when cancelled after a failure and retry', () => {
      const id = requested(1_000);
      payouts.amend(id, 3_000);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markFailed(id);
      payouts.retry(id);
      expect(payouts.get(id)?.amount).toBe(3_000);
      payouts.cancel(id);
      expect(balance()).toBe(10_000);
    });
  });

  it('keeps the books balanced through any mix of calls', () => {
    const ids: string[] = [];
    const calls = [
      'approve',
      'startProcessing',
      'markPaid',
      'markFailed',
      'retry',
      'cancel',
    ] as const;
    // A fixed linear congruential generator, so a failure can be reproduced.
    let seed = 1;
    const random = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };

    for (let step = 0; step < 5_000; step++) {
      const id = ids[random(ids.length + 1)] ?? 'po_404';
      const choice = random(calls.length + 2);
      const call = calls[choice];
      if (call !== undefined) {
        payouts[call](id);
      } else if (choice === calls.length) {
        payouts.amend(id, random(3_000));
      } else {
        const created = payouts.request('w1', random(3_000));
        if (created.ok) ids.push(created.value.id);
      }

      const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
      const paidOut = 0 - ledger.balance('w1');
      expect(balance() + reserved + paidOut).toBe(10_000);
    }
  });
});
