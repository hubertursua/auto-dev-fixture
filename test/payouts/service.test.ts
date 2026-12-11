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
});

describe('payout service amend', () => {
  let now: Date;
  let wallets: WalletStore;
  let ledger: Ledger;
  let payouts: PayoutService;

  const amendedAt = new Date('2025-07-02T09:30:00Z');
  const tick = (): Date => now;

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
    now = requestedAt;
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock: tick });
    payouts = createPayoutService({ wallets, ledger, clock: tick });
  });

  it('raises a pending payout, reserving the difference', () => {
    const id = requested(4_000);
    now = amendedAt;
    expect(payouts.amend(id, 5_000)).toEqual({
      ok: true,
      value: {
        id,
        walletId: 'w1',
        amount: 5_000,
        status: 'pending',
        requestedAt,
        updatedAt: amendedAt,
      },
    });
    expect(payouts.get(id)?.amount).toBe(5_000);
    expect(balance()).toBe(5_000);
  });

  it('lowers an approved payout, returning the difference', () => {
    const id = requested(4_000);
    payouts.approve(id);
    now = amendedAt;
    expect(payouts.amend(id, 2_000)).toMatchObject({
      ok: true,
      value: { id, amount: 2_000, status: 'approved', requestedAt, updatedAt: amendedAt },
    });
    expect(balance()).toBe(8_000);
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

  it('allows a raise that uses the whole available balance', () => {
    const id = requested(4_000);
    expect(payouts.amend(id, 10_000).ok).toBe(true);
    expect(balance()).toBe(0);
  });

  it('accepts the minimum amount and rejects one unit less', () => {
    const id = requested(4_000);
    expect(payouts.amend(id, 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 100, requested: 99 },
    });
    expect(balance()).toBe(6_000);
    expect(payouts.amend(id, 100).ok).toBe(true);
    expect(balance()).toBe(9_900);
  });

  it('uses the configured minimum', () => {
    const strict = createPayoutService({
      wallets,
      ledger,
      clock: tick,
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

  it.each([0, -100, 150.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the invalid amount %s and changes nothing',
    (amount) => {
      const id = requested(4_000);
      const before = payouts.get(id);
      expect(payouts.amend(id, amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expect(payouts.get(id)).toBe(before);
      expect(balance()).toBe(6_000);
    },
  );

  it('reports an unknown payout', () => {
    expect(payouts.amend('po_404', 500)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_NOT_FOUND', payoutId: 'po_404' },
    });
    expect(balance()).toBe(10_000);
  });

  it.each([
    ['processing', ['approve', 'startProcessing']],
    ['failed', ['approve', 'startProcessing', 'markFailed']],
    ['paid', ['approve', 'startProcessing', 'markPaid']],
    ['cancelled', ['cancel']],
  ] as const)('returns NOT_AMENDABLE for a %s payout and changes nothing', (status, steps) => {
    const id = requested(4_000);
    for (const step of steps) payouts[step](id);
    const before = payouts.get(id);
    const walletBefore = balance();
    expect(payouts.amend(id, 5_000)).toEqual({
      ok: false,
      error: {
        code: 'NOT_AMENDABLE',
        message: `cannot amend payout ${id} while it is ${status}`,
        payoutId: id,
        status,
      },
    });
    expect(payouts.get(id)).toBe(before);
    expect(balance()).toBe(walletBefore);
  });

  it('passes INSUFFICIENT_FUNDS through from the wallet and changes nothing', () => {
    const id = requested(4_000);
    const before = payouts.get(id);
    expect(payouts.amend(id, 10_001)).toEqual({
      ok: false,
      error: {
        code: 'INSUFFICIENT_FUNDS',
        message: 'wallet w1 has 6000 available, 6001 requested',
        available: 6_000,
        requested: 6_001,
      },
    });
    expect(payouts.get(id)).toBe(before);
    expect(balance()).toBe(6_000);
  });

  it('runs its checks in order', () => {
    const id = requested(4_000);
    payouts.cancel(id);
    // Invalid, then below minimum, then not found, then not amendable, then funds.
    expect(payouts.amend('po_404', -1)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
    expect(payouts.amend('po_404', 50)).toMatchObject({
      error: { code: 'BELOW_MINIMUM_PAYOUT' },
    });
    expect(payouts.amend('po_404', 50_000)).toMatchObject({
      error: { code: 'PAYOUT_NOT_FOUND' },
    });
    expect(payouts.amend(id, 50)).toMatchObject({ error: { code: 'BELOW_MINIMUM_PAYOUT' } });
    expect(payouts.amend(id, 50_000)).toMatchObject({ error: { code: 'NOT_AMENDABLE' } });
  });

  it('pays the amended amount', () => {
    const id = requested(4_000);
    payouts.amend(id, 3_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(payouts.markPaid(id)).toMatchObject({ ok: true, value: { amount: 3_000 } });
    expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 3_000 }]);
    expect(balance()).toBe(7_000);
  });

  it('refunds the amended amount when cancelled', () => {
    const id = requested(4_000);
    payouts.approve(id);
    payouts.amend(id, 6_000);
    expect(balance()).toBe(4_000);
    payouts.cancel(id);
    expect(balance()).toBe(10_000);
  });

  it('keeps the amended amount through a failure and retry', () => {
    const id = requested(4_000);
    payouts.amend(id, 1_500);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markFailed(id);
    expect(payouts.retry(id)).toMatchObject({ ok: true, value: { amount: 1_500 } });
    expect(payouts.cancel(id)).toMatchObject({ ok: true, value: { amount: 1_500 } });
    expect(balance()).toBe(10_000);
  });
});

describe('payout service books', () => {
  const OPEN_STATUSES: readonly string[] = ['pending', 'approved', 'processing', 'failed'];
  const walletIds = ['w1', 'w2'];

  let wallets: WalletStore;
  let ledger: Ledger;
  let payouts: PayoutService;
  let deposited: Map<string, number>;
  let ids: string[];

  /** Deposits = balance + reserved by open payouts + paid out (ledger debits minus credits). */
  const expectBalanced = (): void => {
    for (const walletId of walletIds) {
      const wallet = wallets.get(walletId);
      if (!wallet.ok) throw new Error(wallet.error.message);
      let reserved = 0;
      for (const id of ids) {
        const payout = payouts.get(id);
        if (payout?.walletId === walletId && OPEN_STATUSES.includes(payout.status)) {
          reserved += payout.amount;
        }
      }
      const paidOut = -ledger.balance(walletId);
      expect(wallet.value.balance + reserved + paidOut).toBe(deposited.get(walletId));
    }
  };

  const deposit = (walletId: string, amount: number): void => {
    wallets.deposit(walletId, amount);
    deposited.set(walletId, (deposited.get(walletId) ?? 0) + amount);
  };

  beforeEach(() => {
    wallets = createWalletStore();
    ledger = createLedger({ clock });
    payouts = createPayoutService({ wallets, ledger, clock });
    deposited = new Map();
    ids = [];
    for (const walletId of walletIds) {
      wallets.open(walletId);
      deposit(walletId, 5_000);
    }
  });

  it('does not let a paid payout be cancelled', () => {
    const created = payouts.request('w1', 2_000);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    ids.push(id);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(payouts.get(id)?.status).toBe('paid');
    expect(ledger.entries('w1')).toHaveLength(1);
    expectBalanced();
  });

  it('balance after any sequence of calls, successful or not', () => {
    // xorshift32 with a fixed seed, so a failing sequence is reproducible.
    let seed = 0x2545f491;
    const random = (n: number): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % n;
    };
    const pick = <T>(items: readonly T[]): T => items[random(items.length)] as T;
    const amounts = [-5, 0, 50, 99, 100, 250, 1_000, 2_500, 4_999, 5_000, 7_000];
    const moves = [
      'approve',
      'startProcessing',
      'markPaid',
      'markFailed',
      'retry',
      'cancel',
    ] as const;
    const pickId = (): string => (ids.length === 0 || random(10) === 0 ? 'po_404' : pick(ids));

    for (let step = 0; step < 3_000; step++) {
      const action = random(10);
      if (action < 2) {
        const result = payouts.request(pick(walletIds), pick(amounts));
        if (result.ok) ids.push(result.value.id);
      } else if (action < 4) {
        payouts.amend(pickId(), pick(amounts));
      } else if (action < 9) {
        payouts[pick(moves)](pickId());
      } else {
        deposit(pick(walletIds), 1 + random(3_000));
      }
      expectBalanced();
    }
    expect(ids.length).toBeGreaterThan(50);
    expect(ids.some((id) => payouts.get(id)?.status === 'paid')).toBe(true);
  });
});
