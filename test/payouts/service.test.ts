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

  it('has no daily limit by default', () => {
    for (let i = 0; i < 10; i++) {
      requested(1_000);
    }
    expect(balance()).toBe(0);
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

describe('daily payout limit', () => {
  let now: Date;
  let wallets: WalletStore;
  let payouts: PayoutService;

  const balance = (walletId: string): number => {
    const wallet = wallets.get(walletId);
    if (!wallet.ok) throw new Error(wallet.error.message);
    return wallet.value.balance;
  };

  const requested = (walletId: string, amount: number): string => {
    const result = payouts.request(walletId, amount);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  };

  beforeEach(() => {
    now = new Date('2025-07-01T08:00:00Z');
    const clock = () => now;
    wallets = createWalletStore();
    for (const id of ['w1', 'w2']) {
      wallets.open(id);
      wallets.deposit(id, 100_000);
    }
    payouts = createPayoutService({
      wallets,
      ledger: createLedger({ clock }),
      clock,
      config: withOverrides({ payoutLimit: 5_000 }),
    });
  });

  it('accepts payouts up to exactly the limit and refuses one unit more', () => {
    requested('w1', 3_000);
    requested('w1', 2_000);
    expect(payouts.request('w1', 100)).toEqual({
      ok: false,
      error: {
        code: 'PAYOUT_LIMIT_EXCEEDED',
        message:
          'wallet w1 may pay out 5000 per day; 5000 already requested today, 100 more requested',
        limit: 5_000,
        requested: 100,
        used: 5_000,
      },
    });
  });

  it('refuses a request that would cross the limit without touching the wallet', () => {
    requested('w1', 4_000);
    expect(payouts.request('w1', 1_001)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED', limit: 5_000, requested: 1_001, used: 4_000 },
    });
    expect(balance('w1')).toBe(96_000);
    expect(payouts.listOpen()).toHaveLength(1);
    expect(payouts.request('w1', 1_000).ok).toBe(true);
  });

  it('refuses a single payout larger than the limit', () => {
    expect(payouts.request('w1', 5_001)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED', used: 0, requested: 5_001 },
    });
  });

  it('starts counting again at midnight UTC', () => {
    now = new Date('2025-07-01T23:59:59.999Z');
    requested('w1', 5_000);
    expect(payouts.request('w1', 100)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
    });
    now = new Date('2025-07-02T00:00:00Z');
    expect(payouts.request('w1', 5_000).ok).toBe(true);
  });

  it('groups by UTC day, not by the local date of the timestamp', () => {
    // 22:00 on 1 July at UTC-03:00 is 01:00 on 2 July UTC, the same UTC day as the next request.
    now = new Date('2025-07-01T22:00:00-03:00');
    requested('w1', 5_000);
    now = new Date('2025-07-02T10:00:00Z');
    expect(payouts.request('w1', 100)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED', used: 5_000 },
    });
  });

  it('frees the amount of a cancelled payout', () => {
    const id = requested('w1', 5_000);
    payouts.cancel(id);
    expect(payouts.request('w1', 5_000).ok).toBe(true);
  });

  it('keeps counting paid and failed payouts', () => {
    const paid = requested('w1', 2_000);
    payouts.approve(paid);
    payouts.startProcessing(paid);
    payouts.markPaid(paid);
    const failed = requested('w1', 3_000);
    payouts.approve(failed);
    payouts.startProcessing(failed);
    payouts.markFailed(failed);
    expect(payouts.request('w1', 100)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED', used: 5_000 },
    });
  });

  it('counts each wallet separately', () => {
    requested('w1', 5_000);
    expect(payouts.request('w2', 5_000).ok).toBe(true);
  });

  it('checks the limit after the minimum and before the wallet', () => {
    expect(payouts.request('w1', 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT' },
    });
    wallets.open('empty');
    expect(payouts.request('empty', 6_000)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
    });
    expect(payouts.request('empty', 4_000)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS' },
    });
  });

  it('reports a missing wallet rather than the limit', () => {
    expect(payouts.request('missing', 6_000)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND', walletId: 'missing' },
    });
  });
});
