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

  it('does not refund a paid payout', () => {
    const id = requested(2_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(balance()).toBe(8_000);
    expect(ledger.balance('w1')).toBe(-2_000);
  });

  describe('amend', () => {
    it('reserves the difference when raised, keeping id, status and requestedAt', () => {
      let now = requestedAt;
      const service = createPayoutService({ wallets, ledger, clock: () => now });
      service.request('w1', 4_000);
      service.approve('po_1');
      now = new Date('2025-07-02T09:00:00Z');
      const expected = {
        id: 'po_1',
        walletId: 'w1',
        amount: 5_000,
        status: 'approved',
        requestedAt,
        updatedAt: now,
      };
      expect(service.amend('po_1', 5_000)).toEqual({ ok: true, value: expected });
      expect(service.get('po_1')).toEqual(expected);
      expect(balance()).toBe(5_000);
    });

    it('returns the difference when lowered', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 100)).toMatchObject({ ok: true, value: { amount: 100 } });
      expect(balance()).toBe(9_900);
    });

    it('moves no money when the amount is unchanged', () => {
      const id = requested(10_000);
      expect(payouts.amend(id, 10_000)).toMatchObject({ ok: true, value: { amount: 10_000 } });
      expect(balance()).toBe(0);
    });

    it('can raise by exactly the remaining balance but not one unit more', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 10_001)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS', available: 6_000, requested: 6_001 },
      });
      expect(payouts.get(id)?.amount).toBe(4_000);
      expect(balance()).toBe(6_000);
      expect(payouts.amend(id, 10_000).ok).toBe(true);
      expect(balance()).toBe(0);
    });

    it('checks amount, minimum, existence, status and funds in that order', () => {
      const id = requested(1_000);
      payouts.approve(id);
      payouts.startProcessing(id);
      const before = payouts.get(id);
      const code = (payoutId: string, amount: number) => {
        const result = payouts.amend(payoutId, amount);
        return result.ok ? undefined : result.error.code;
      };
      expect(code('po_404', 0)).toBe('INVALID_AMOUNT');
      expect(code(id, 100.5)).toBe('INVALID_AMOUNT');
      expect(code('po_404', 99)).toBe('BELOW_MINIMUM_PAYOUT');
      expect(code(id, 99)).toBe('BELOW_MINIMUM_PAYOUT');
      expect(code('po_404', 50_000)).toBe('PAYOUT_NOT_FOUND');
      expect(code(id, 50_000)).toBe('NOT_AMENDABLE');
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(9_000);
    });

    it.each([
      ['processing', ['approve', 'startProcessing']],
      ['paid', ['approve', 'startProcessing', 'markPaid']],
      ['failed', ['approve', 'startProcessing', 'markFailed']],
      ['cancelled', ['cancel']],
    ] as const)('rejects a %s payout', (status, steps) => {
      const id = requested(1_000);
      for (const step of steps) payouts[step](id);
      const before = balance();
      expect(payouts.amend(id, 2_000)).toMatchObject({
        ok: false,
        error: { code: 'NOT_AMENDABLE', payoutId: id, status },
      });
      expect(payouts.get(id)?.amount).toBe(1_000);
      expect(balance()).toBe(before);
    });

    it('uses the amended amount when cancelled', () => {
      const id = requested(1_000);
      payouts.amend(id, 3_000);
      payouts.cancel(id);
      expect(balance()).toBe(10_000);
    });

    it('uses the amended amount through failure, retry and payment', () => {
      const id = requested(1_000);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markFailed(id);
      payouts.retry(id);
      payouts.amend(id, 2_500);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markPaid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);
    });
  });

  it('keeps the books balanced after every call in mixed sequences', () => {
    const deposited = 10_000;
    const ids = ['po_1', 'po_2', 'po_3', 'po_404'];
    const amounts = [0, 99, 100, 900, 2_500, 20_000];

    // Fixed-seed generator, so a failure reproduces.
    let seed = 1;
    const pick = <T>(items: readonly T[]): T => {
      seed = (seed * 48_271) % 2_147_483_647;
      return items[seed % items.length] as T;
    };
    const calls = [
      () => payouts.request('w1', pick(amounts)),
      () => payouts.amend(pick(ids), pick(amounts)),
      () => payouts.approve(pick(ids)),
      () => payouts.startProcessing(pick(ids)),
      () => payouts.markPaid(pick(ids)),
      () => payouts.markFailed(pick(ids)),
      () => payouts.retry(pick(ids)),
      () => payouts.cancel(pick(ids)),
    ];

    for (let run = 0; run < 200; run++) {
      wallets = createWalletStore();
      wallets.open('w1');
      wallets.deposit('w1', deposited);
      ledger = createLedger({ clock });
      payouts = createPayoutService({ wallets, ledger, clock });
      for (let step = 0; step < 60; step++) {
        pick(calls)();
        const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
        expect(balance() + reserved - ledger.balance('w1')).toBe(deposited);
      }
    }
  });
});
