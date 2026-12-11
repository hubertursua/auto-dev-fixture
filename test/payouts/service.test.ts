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
  });

  describe('amend', () => {
    const amendedAt = new Date('2025-07-02T09:30:00Z');

    const amending = (): PayoutService => {
      let now = requestedAt;
      const service = createPayoutService({ wallets, ledger, clock: () => now });
      const id = service.request('w1', 4_000);
      if (!id.ok) throw new Error(id.error.message);
      now = amendedAt;
      return service;
    };

    it('raises the amount and reserves the difference', () => {
      const service = amending();
      expect(service.amend('po_1', 5_000)).toEqual({
        ok: true,
        value: {
          id: 'po_1',
          walletId: 'w1',
          amount: 5_000,
          status: 'pending',
          requestedAt,
          updatedAt: amendedAt,
        },
      });
      expect(balance()).toBe(5_000);
      expect(service.get('po_1')?.amount).toBe(5_000);
    });

    it('lowers the amount of an approved payout and returns the difference', () => {
      const service = amending();
      service.approve('po_1');
      expect(service.amend('po_1', 1_500)).toMatchObject({
        ok: true,
        value: { amount: 1_500, status: 'approved', requestedAt, updatedAt: amendedAt },
      });
      expect(balance()).toBe(8_500);
    });

    it('accepts the same amount without touching the wallet', () => {
      const service = amending();
      expect(service.amend('po_1', 4_000)).toMatchObject({
        ok: true,
        value: { amount: 4_000, updatedAt: amendedAt },
      });
      expect(balance()).toBe(6_000);
    });

    it('can raise by exactly the available balance', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 10_000)).toMatchObject({ ok: true, value: { amount: 10_000 } });
      expect(balance()).toBe(0);
    });

    it('uses the amended amount when paid', () => {
      const id = requested(4_000);
      payouts.amend(id, 3_200);
      payouts.approve(id);
      payouts.startProcessing(id);
      payouts.markPaid(id);
      expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 3_200 }]);
      expect(balance()).toBe(6_800);
    });

    it('refunds the amended amount when cancelled, including after a failure', () => {
      const raised = requested(1_000);
      payouts.amend(raised, 2_500);
      payouts.cancel(raised);
      expect(balance()).toBe(10_000);

      const lowered = requested(4_000);
      payouts.amend(lowered, 3_000);
      payouts.approve(lowered);
      payouts.startProcessing(lowered);
      payouts.markFailed(lowered);
      expect(balance()).toBe(7_000);
      payouts.retry(lowered);
      payouts.cancel(lowered);
      expect(balance()).toBe(10_000);
    });

    it('rejects an invalid amount', () => {
      const id = requested(1_000);
      for (const amount of [0, -100, 150.5, Number.NaN]) {
        expect(payouts.amend(id, amount)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_AMOUNT' },
        });
      }
    });

    it('rejects an amount under the configured minimum', () => {
      const strict = createPayoutService({
        wallets,
        ledger,
        clock,
        config: withOverrides({ minPayoutAmount: 1_000 }),
      });
      const id = strict.request('w1', 2_000);
      if (!id.ok) throw new Error(id.error.message);
      expect(strict.amend(id.value.id, 999)).toMatchObject({
        ok: false,
        error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
      });
      expect(strict.amend(id.value.id, 1_000).ok).toBe(true);
    });

    it('reports an unknown payout', () => {
      expect(payouts.amend('po_404', 500)).toMatchObject({
        ok: false,
        error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
      });
    });

    it('refuses to amend a payout that is no longer pending or approved', () => {
      const processing = requested(1_000);
      payouts.approve(processing);
      payouts.startProcessing(processing);
      const failed = requested(1_000);
      payouts.approve(failed);
      payouts.startProcessing(failed);
      payouts.markFailed(failed);
      const paid = requested(1_000);
      payouts.approve(paid);
      payouts.startProcessing(paid);
      payouts.markPaid(paid);
      const cancelled = requested(1_000);
      payouts.cancel(cancelled);

      for (const [id, status] of [
        [processing, 'processing'],
        [failed, 'failed'],
        [paid, 'paid'],
        [cancelled, 'cancelled'],
      ] as const) {
        expect(payouts.amend(id, 2_000)).toEqual({
          ok: false,
          error: {
            code: 'NOT_AMENDABLE',
            message: `cannot amend payout ${id} while it is ${status}`,
            payoutId: id,
            status,
          },
        });
        expect(payouts.get(id)?.amount).toBe(1_000);
      }
      expect(balance()).toBe(7_000);
    });

    it('passes the wallet error through when the wallet cannot cover a raise', () => {
      const id = requested(4_000);
      expect(payouts.amend(id, 10_001)).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_FUNDS', available: 6_000, requested: 6_001 },
      });
      expect(payouts.get(id)).toMatchObject({ amount: 4_000, updatedAt: requestedAt });
      expect(balance()).toBe(6_000);
    });

    it('runs the checks in order', () => {
      const processing = requested(9_000);
      payouts.approve(processing);
      payouts.startProcessing(processing);
      // Each call fails every check from its expected one onwards.
      expect(payouts.amend('po_404', 0)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
      expect(payouts.amend('po_404', 99)).toMatchObject({
        error: { code: 'BELOW_MINIMUM_PAYOUT' },
      });
      expect(payouts.amend('po_404', 50_000)).toMatchObject({
        error: { code: 'PAYOUT_NOT_FOUND' },
      });
      expect(payouts.amend(processing, 50_000)).toMatchObject({
        error: { code: 'NOT_AMENDABLE' },
      });
      expect(balance()).toBe(1_000);
    });
  });

  it('keeps the books balanced across any sequence of calls', () => {
    // Deterministic pseudo-random generator (mulberry32), so failures reproduce.
    let seed = 272;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;

    wallets.open('w2');
    wallets.deposit('w2', 3_000);
    const deposited = new Map([
      ['w1', 10_000],
      ['w2', 3_000],
    ]);
    const amounts = [0, -5, 1.5, 50, 99, 100, 250, 1_000, 2_999, 4_000, 12_000];
    const ids = (): string[] => [
      'po_404',
      ...Array.from({ length: 12 }, (_, i) => `po_${String(i + 1)}`),
    ];

    const assertBalanced = (): void => {
      for (const [walletId, total] of deposited) {
        const wallet = wallets.get(walletId);
        if (!wallet.ok) throw new Error(wallet.error.message);
        const reserved = payouts
          .listOpen()
          .filter((p) => p.walletId === walletId)
          .reduce((sum, p) => sum + p.amount, 0);
        const paidOut = -ledger.balance(walletId);
        expect(wallet.value.balance + reserved + paidOut).toBe(total);
      }
    };

    for (let step = 0; step < 2_000; step += 1) {
      const id = pick(ids());
      switch (pick(['request', 'amend', 'approve', 'start', 'paid', 'failed', 'retry', 'cancel'])) {
        case 'request':
          payouts.request(pick(['w1', 'w2', 'missing']), pick(amounts));
          break;
        case 'amend':
          payouts.amend(id, pick(amounts));
          break;
        case 'approve':
          payouts.approve(id);
          break;
        case 'start':
          payouts.startProcessing(id);
          break;
        case 'paid':
          payouts.markPaid(id);
          break;
        case 'failed':
          payouts.markFailed(id);
          break;
        case 'retry':
          payouts.retry(id);
          break;
        case 'cancel':
          payouts.cancel(id);
          break;
      }
      assertBalanced();
    }
    expect(ledger.entries().length).toBeGreaterThan(0);
  });
});
