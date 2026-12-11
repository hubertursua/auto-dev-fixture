import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import type { PayoutStatus } from '../../src/payouts/status.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const amendedAt = new Date('2025-07-02T09:30:00Z');

describe('amending a payout', () => {
  let now: Date;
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

  const inStatus = (status: PayoutStatus, amount = 1_000): string => {
    const id = requested(amount);
    const path: Record<PayoutStatus, readonly (() => unknown)[]> = {
      pending: [],
      approved: [() => payouts.approve(id)],
      processing: [() => payouts.approve(id), () => payouts.startProcessing(id)],
      paid: [
        () => payouts.approve(id),
        () => payouts.startProcessing(id),
        () => payouts.markPaid(id),
      ],
      failed: [
        () => payouts.approve(id),
        () => payouts.startProcessing(id),
        () => payouts.markFailed(id),
      ],
      cancelled: [() => payouts.cancel(id)],
    };
    for (const step of path[status]) step();
    expect(payouts.get(id)?.status).toBe(status);
    return id;
  };

  beforeEach(() => {
    now = requestedAt;
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock: () => now });
    payouts = createPayoutService({ wallets, ledger, clock: () => now });
  });

  it('raises the amount and reserves the difference', () => {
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
    expect(balance()).toBe(4_500);
    expect(payouts.get(id)?.amount).toBe(5_500);
  });

  it('lowers the amount of an approved payout and returns the difference', () => {
    const id = inStatus('approved', 4_000);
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

  it('can reserve the whole remaining balance', () => {
    const id = requested(4_000);
    expect(payouts.amend(id, 10_000).ok).toBe(true);
    expect(balance()).toBe(0);
  });

  it('uses the amended amount when paid', () => {
    const id = requested(4_000);
    payouts.amend(id, 2_500);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_500 }]);
    expect(balance()).toBe(7_500);
  });

  it('uses the amended amount when cancelled', () => {
    const id = requested(4_000);
    payouts.amend(id, 6_000);
    expect(balance()).toBe(4_000);
    payouts.cancel(id);
    expect(balance()).toBe(10_000);
  });

  it('rejects an invalid amount', () => {
    const id = requested(4_000);
    for (const amount of [0, -100, 12.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(payouts.amend(id, amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
    expect(payouts.get(id)?.amount).toBe(4_000);
    expect(balance()).toBe(6_000);
  });

  it('rejects an amount under the configured minimum', () => {
    const strict = createPayoutService({
      wallets,
      ledger,
      clock: () => now,
      config: withOverrides({ minPayoutAmount: 1_000 }),
    });
    const created = strict.request('w1', 2_000);
    if (!created.ok) throw new Error(created.error.message);
    expect(strict.amend(created.value.id, 999)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
    });
    expect(strict.amend(created.value.id, 1_000).ok).toBe(true);
  });

  it('reports an unknown payout', () => {
    expect(payouts.amend('po_404', 500)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
    });
  });

  it.each(['processing', 'paid', 'failed', 'cancelled'] as const)(
    'rejects amending a %s payout and changes nothing',
    (status) => {
      const id = inStatus(status);
      const before = payouts.get(id);
      const walletBefore = balance();
      const entriesBefore = ledger.entries().length;
      now = amendedAt;
      expect(payouts.amend(id, 2_000)).toMatchObject({
        ok: false,
        error: { code: 'NOT_AMENDABLE', payoutId: id, status },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(walletBefore);
      expect(ledger.entries()).toHaveLength(entriesBefore);
    },
  );

  it('passes through the wallet error when it cannot cover a raise', () => {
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
  });

  it('runs the checks in order', () => {
    const paid = inStatus('paid');
    expect(payouts.amend('po_404', -1)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
    expect(payouts.amend('po_404', 50)).toMatchObject({
      error: { code: 'BELOW_MINIMUM_PAYOUT' },
    });
    expect(payouts.amend(paid, 50)).toMatchObject({ error: { code: 'BELOW_MINIMUM_PAYOUT' } });
    expect(payouts.amend('po_404', 1_000_000)).toMatchObject({
      error: { code: 'PAYOUT_NOT_FOUND' },
    });
    expect(payouts.amend(paid, 1_000_000)).toMatchObject({ error: { code: 'NOT_AMENDABLE' } });
  });
});

describe('payout books', () => {
  const OPEN: readonly PayoutStatus[] = ['pending', 'approved', 'processing', 'failed'];
  const OPS = [
    'request',
    'amend',
    'approve',
    'startProcessing',
    'markPaid',
    'markFailed',
    'retry',
    'cancel',
  ] as const;
  const WALLETS = ['a', 'b', 'c'];
  const AMOUNTS = [-5, 0, 1.5, 50, 99, 100, 250, 1_000, 2_500, 7_000];

  /** A small deterministic PRNG so failures are reproducible. */
  const lcg = (seed: number) => (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };

  it('balance for every wallet after any sequence of calls', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const random = lcg(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
      const wallets = createWalletStore();
      const ledger = createLedger();
      const payouts = createPayoutService({ wallets, ledger });
      const deposited = new Map<string, number>();
      for (const w of WALLETS) {
        wallets.open(w);
        const amount = 1_000 + Math.floor(random() * 5_000);
        wallets.deposit(w, amount);
        deposited.set(w, amount);
      }
      const created: string[] = [];
      const anyId = (): string =>
        random() < 0.05 ? 'po_404' : pick(created.length ? created : ['po_404']);

      for (let step = 0; step < 200; step++) {
        const op = pick(OPS);
        if (op === 'request') {
          const result = payouts.request(pick([...WALLETS, 'missing']), pick(AMOUNTS));
          if (result.ok) created.push(result.value.id);
        } else if (op === 'amend') payouts.amend(anyId(), pick(AMOUNTS));
        else payouts[op](anyId());

        const all = created.map((id) => payouts.get(id)).filter((p) => p !== undefined);
        for (const w of WALLETS) {
          const wallet = wallets.get(w);
          if (!wallet.ok) throw new Error(wallet.error.message);
          const reserved = all
            .filter((p) => p.walletId === w && OPEN.includes(p.status))
            .reduce((sum, p) => sum + p.amount, 0);
          const paidOut = -ledger.balance(w);
          expect(
            wallet.value.balance + reserved + paidOut,
            `seed ${String(seed)}, step ${String(step)}, wallet ${w}`,
          ).toBe(deposited.get(w));
        }
      }
    }
  });

  it('do not let a paid payout be cancelled', () => {
    const wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    const ledger = createLedger();
    const payouts = createPayoutService({ wallets, ledger });
    const created = payouts.request('w1', 2_000);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(wallets.get('w1')).toMatchObject({ ok: true, value: { balance: 8_000 } });
    expect(ledger.balance('w1')).toBe(-2_000);
  });
});
