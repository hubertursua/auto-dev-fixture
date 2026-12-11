import { beforeEach, describe, expect, it } from 'vitest';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import type { PayoutStatus } from '../../src/payouts/status.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

describe('amending a payout', () => {
  const start = new Date('2025-07-01T08:00:00Z');
  const later = new Date('2025-07-02T08:00:00Z');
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

  const inStatus = (status: PayoutStatus): string => {
    const id = requested(1_000);
    if (status === 'cancelled') payouts.cancel(id);
    if (status !== 'pending' && status !== 'cancelled') payouts.approve(id);
    if (['processing', 'paid', 'failed'].includes(status)) payouts.startProcessing(id);
    if (status === 'paid') payouts.markPaid(id);
    if (status === 'failed') payouts.markFailed(id);
    expect(payouts.get(id)?.status).toBe(status);
    return id;
  };

  beforeEach(() => {
    now = start;
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock });
    payouts = createPayoutService({ wallets, ledger, clock });
  });

  it.each(['pending', 'approved'] as const)('raises and lowers a %s payout', (status) => {
    const id = inStatus(status);
    now = later;
    expect(payouts.amend(id, 4_000)).toEqual({
      ok: true,
      value: {
        id,
        walletId: 'w1',
        amount: 4_000,
        status,
        requestedAt: start,
        updatedAt: later,
      },
    });
    expect(balance()).toBe(6_000);
    expect(payouts.amend(id, 100)).toMatchObject({ ok: true, value: { amount: 100 } });
    expect(balance()).toBe(9_900);
    expect(payouts.get(id)?.amount).toBe(100);
  });

  it('accepts an unchanged amount without moving money', () => {
    const id = requested(1_000);
    now = later;
    expect(payouts.amend(id, 1_000)).toMatchObject({ ok: true, value: { updatedAt: later } });
    expect(balance()).toBe(9_000);
  });

  it('can reserve the whole balance but no more', () => {
    const id = requested(1_000);
    const before = payouts.get(id);
    now = later;
    expect(payouts.amend(id, 10_001)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS', available: 9_000, requested: 9_001 },
    });
    expect(payouts.get(id)).toBe(before);
    expect(balance()).toBe(9_000);
    expect(payouts.amend(id, 10_000).ok).toBe(true);
    expect(balance()).toBe(0);
  });

  it.each(['processing', 'paid', 'failed', 'cancelled'] as const)(
    'refuses a %s payout',
    (status) => {
      const id = inStatus(status);
      const before = payouts.get(id);
      const available = balance();
      expect(payouts.amend(id, 50_000)).toMatchObject({
        ok: false,
        error: { code: 'NOT_AMENDABLE', payoutId: id, status },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(available);
    },
  );

  it('checks the amount, then the payout, then the funds', () => {
    const done = inStatus('cancelled');
    expect(payouts.amend('po_404', 1.5)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
    expect(payouts.amend('po_404', 99)).toMatchObject({
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
    });
    expect(payouts.amend(done, 99)).toMatchObject({ error: { code: 'BELOW_MINIMUM_PAYOUT' } });
    expect(payouts.amend('po_404', 50_000)).toMatchObject({
      error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
    });
    expect(balance()).toBe(10_000);
  });

  it('uses the amended amount when paid or cancelled', () => {
    const paid = requested(1_000);
    const cancelled = requested(1_000);
    payouts.amend(paid, 3_000);
    payouts.amend(cancelled, 2_000);
    payouts.approve(paid);
    payouts.startProcessing(paid);
    payouts.markPaid(paid);
    payouts.cancel(cancelled);
    expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 3_000 }]);
    expect(balance()).toBe(7_000);
  });

  it('does not refund a paid payout', () => {
    const id = inStatus('paid');
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(balance()).toBe(9_000);
  });

  it('moves no money when the clock throws', () => {
    let broken = false;
    const service = createPayoutService({
      wallets,
      ledger,
      clock: () => {
        if (broken) throw new Error('no time');
        return start;
      },
    });
    service.request('w1', 1_000);
    broken = true;
    expect(() => service.request('w1', 1_000)).toThrow('no time');
    expect(() => service.amend('po_1', 2_000)).toThrow('no time');
    expect(() => service.cancel('po_1')).toThrow('no time');
    expect(balance()).toBe(9_000);
    expect(service.get('po_1')).toMatchObject({ amount: 1_000, status: 'pending' });
  });

  it('keeps the books balanced over random sequences of calls', () => {
    let seed = 1;
    const random = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const steps = [
      'approve',
      'startProcessing',
      'markPaid',
      'markFailed',
      'retry',
      'cancel',
    ] as const;
    for (let i = 0; i < 5_000; i++) {
      const id = `po_${String(1 + random(payouts.listOpen().length + 5))}`;
      const amount = random(3_000);
      const choice = random(steps.length + 2);
      const step = steps[choice];
      if (step !== undefined) payouts[step](id);
      else if (choice === steps.length) payouts.amend(id, amount);
      else payouts.request('w1', amount);

      const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
      expect(balance() + reserved - ledger.balance('w1')).toBe(10_000);
    }
  });
});
