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

  it('does not refund a paid payout when asked to cancel it', () => {
    const id = requested(4_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(payouts.get(id)?.status).toBe('paid');
    expect(balance()).toBe(6_000);
    expect(ledger.balance('w1')).toBe(-4_000);
  });

  describe('amend', () => {
    const later = new Date('2025-07-02T09:00:00Z');
    let now: Date;

    beforeEach(() => {
      now = requestedAt;
      payouts = createPayoutService({ wallets, ledger, clock: () => now });
    });

    it.each(['pending', 'approved'] as const)('changes the amount of a %s payout', (status) => {
      const id = requested(4_000);
      if (status === 'approved') payouts.approve(id);
      now = later;
      const expected = {
        id,
        walletId: 'w1',
        amount: 7_000,
        status,
        requestedAt,
        updatedAt: later,
      };
      expect(payouts.amend(id, 7_000)).toEqual({ ok: true, value: expected });
      expect(payouts.get(id)).toEqual(expected);
      expect(balance()).toBe(3_000);
    });

    it('returns the difference when the amount is lowered', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 1_000).ok).toBe(true);
      expect(balance()).toBe(9_000);
    });

    it('accepts the current amount without moving money', () => {
      const id = requested(4_000);
      now = later;
      expect(payouts.amend(id, 4_000)).toMatchObject({
        ok: true,
        value: { amount: 4_000, updatedAt: later },
      });
      expect(balance()).toBe(6_000);
    });

    it('needs the wallet to cover only the difference', () => {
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

    it('accepts the configured minimum and rejects one unit less', () => {
      const strict = createPayoutService({
        wallets,
        ledger,
        clock,
        config: withOverrides({ minPayoutAmount: 1_000 }),
      });
      strict.request('w1', 2_000);
      expect(strict.amend('po_1', 999)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
      });
      expect(balance()).toBe(8_000);
      expect(strict.amend('po_1', 1_000).ok).toBe(true);
      expect(balance()).toBe(9_000);
    });

    it('checks the amount, then the minimum, then the id, then the status', () => {
      const id = requested(1_000);
      payouts.cancel(id);
      const code = (payoutId: string, amount: number) => {
        const result = payouts.amend(payoutId, amount);
        return result.ok ? 'ok' : result.error.code;
      };
      expect(code('po_404', 0)).toBe('INVALID_AMOUNT');
      expect(code(id, 1.5)).toBe('INVALID_AMOUNT');
      expect(code('po_404', 99)).toBe('BELOW_MINIMUM_PAYOUT');
      expect(code(id, 99)).toBe('BELOW_MINIMUM_PAYOUT');
      expect(code('po_404', 50_000)).toBe('PAYOUT_NOT_FOUND');
      expect(code(id, 50_000)).toBe('NOT_AMENDABLE');
      expect(balance()).toBe(10_000);
    });

    it.each(['processing', 'failed', 'paid', 'cancelled'] as const)(
      'refuses to amend a %s payout',
      (status) => {
        const id = requested(1_000);
        if (status === 'cancelled') {
          payouts.cancel(id);
        } else {
          payouts.approve(id);
          payouts.startProcessing(id);
          if (status === 'failed') payouts.markFailed(id);
          if (status === 'paid') payouts.markPaid(id);
        }
        const before = payouts.get(id);
        const available = balance();
        expect(payouts.amend(id, 2_000)).toMatchObject({
          ok: false,
          error: { code: 'NOT_AMENDABLE', payoutId: id, status },
        });
        expect(payouts.get(id)).toBe(before);
        expect(balance()).toBe(available);
      },
    );

    it('uses the amended amount when paying and cancelling', () => {
      const paid = requested(4_000);
      const cancelled = requested(1_000);
      payouts.amend(paid, 2_500);
      payouts.amend(cancelled, 3_000);
      payouts.approve(paid);
      payouts.startProcessing(paid);
      payouts.markPaid(paid);
      payouts.cancel(cancelled);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
      expect(balance()).toBe(7_500);
    });
  });

  it('keeps the books balanced after every call in a long mixed sequence', () => {
    wallets.deposit('w1', 90_000);
    const ids = ['po_404'];
    const outcomes = new Set<string>();
    let seed = 1;
    const pick = <T>(items: readonly T[]): T => {
      seed = (seed * 48_271) % 2_147_483_647;
      return items[seed % items.length] as T;
    };
    const amounts = [0, 99, 100, 700, 2_500, 20_000];
    const steps = {
      request: () => payouts.request('w1', pick(amounts)),
      amend: () => payouts.amend(pick(ids), pick(amounts)),
      approve: () => payouts.approve(pick(ids)),
      startProcessing: () => payouts.startProcessing(pick(ids)),
      markPaid: () => payouts.markPaid(pick(ids)),
      markFailed: () => payouts.markFailed(pick(ids)),
      retry: () => payouts.retry(pick(ids)),
      cancel: () => payouts.cancel(pick(ids)),
    };
    const names = Object.keys(steps) as (keyof typeof steps)[];

    for (let i = 0; i < 2_000; i += 1) {
      const name = pick(names);
      const result = steps[name]();
      outcomes.add(`${name} ${String(result.ok)}`);
      if (result.ok && !ids.includes(result.value.id)) ids.push(result.value.id);
      const reserved = payouts.listOpen().reduce((total, payout) => total + payout.amount, 0);
      // The ledger balance is credits minus debits, so subtracting it adds what was paid out.
      expect(balance() + reserved - ledger.balance('w1')).toBe(100_000);
    }
    // Every method both succeeded and failed at least once.
    expect(outcomes.size).toBe(names.length * 2);
  });
});
