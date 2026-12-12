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

describe('daily payout limit', () => {
  let now: Date;
  let wallets: WalletStore;
  let ledger: Ledger;

  const at = (iso: string): void => {
    now = new Date(iso);
  };

  const service = (payoutLimit?: number): PayoutService =>
    createPayoutService({
      wallets,
      ledger,
      clock: () => now,
      config: withOverrides(payoutLimit === undefined ? {} : { payoutLimit }),
    });

  const balance = (walletId: string): number => {
    const wallet = wallets.get(walletId);
    if (!wallet.ok) throw new Error(wallet.error.message);
    return wallet.value.balance;
  };

  const requested = (payouts: PayoutService, walletId: string, amount: number): string => {
    const result = payouts.request(walletId, amount);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  };

  beforeEach(() => {
    at('2025-07-01T08:00:00Z');
    wallets = createWalletStore();
    for (const id of ['w1', 'w2']) {
      wallets.open(id);
      wallets.deposit(id, 100_000);
    }
    ledger = createLedger({ clock: () => now });
  });

  it('has no limit when none is configured', () => {
    const payouts = service();
    for (let i = 0; i < 10; i++) {
      expect(payouts.request('w1', 10_000).ok).toBe(true);
    }
    expect(balance('w1')).toBe(0);
  });

  it('accepts a payout up to the limit and refuses one unit more', () => {
    const payouts = service(5_000);
    requested(payouts, 'w1', 3_000);
    expect(payouts.request('w1', 2_001)).toEqual({
      ok: false,
      error: {
        code: 'PAYOUT_LIMIT_EXCEEDED',
        message: 'payout of 2001 would exceed the daily limit of 5000 for wallet w1',
        limit: 5_000,
        requested: 2_001,
      },
    });
    expect(payouts.request('w1', 2_000).ok).toBe(true);
    expect(payouts.request('w1', 100)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
    });
  });

  it('refuses a single payout above the limit', () => {
    expect(service(5_000).request('w1', 5_001)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED', limit: 5_000, requested: 5_001 },
    });
  });

  it('reserves nothing and creates no payout when refused', () => {
    const payouts = service(5_000);
    requested(payouts, 'w1', 4_000);
    expect(payouts.request('w1', 1_001).ok).toBe(false);
    expect(balance('w1')).toBe(96_000);
    expect(payouts.listOpen()).toHaveLength(1);
    expect(requested(payouts, 'w1', 1_000)).toBe('po_2');
  });

  it('keeps a separate total for each wallet', () => {
    const payouts = service(5_000);
    requested(payouts, 'w1', 5_000);
    expect(payouts.request('w2', 5_000).ok).toBe(true);
    expect(payouts.request('w1', 100).ok).toBe(false);
  });

  it('starts a fresh total at midnight UTC', () => {
    const payouts = service(5_000);
    at('2025-07-01T23:59:59.999Z');
    requested(payouts, 'w1', 5_000);
    expect(payouts.request('w1', 100).ok).toBe(false);
    at('2025-07-02T00:00:00.000Z');
    expect(payouts.request('w1', 5_000).ok).toBe(true);
  });

  it('frees the amount of a cancelled payout for the rest of the day', () => {
    const payouts = service(5_000);
    const id = requested(payouts, 'w1', 5_000);
    payouts.cancel(id);
    expect(payouts.request('w1', 5_000).ok).toBe(true);
  });

  it('counts paid and failed payouts, until a failed one is cancelled', () => {
    const payouts = service(5_000);
    const paid = requested(payouts, 'w1', 2_000);
    payouts.approve(paid);
    payouts.startProcessing(paid);
    payouts.markPaid(paid);
    const failed = requested(payouts, 'w1', 3_000);
    payouts.approve(failed);
    payouts.startProcessing(failed);
    payouts.markFailed(failed);
    expect(payouts.request('w1', 100).ok).toBe(false);
    payouts.cancel(failed);
    expect(payouts.request('w1', 3_000).ok).toBe(true);
  });

  it('does not count a retried payout twice', () => {
    const payouts = service(5_000);
    const id = requested(payouts, 'w1', 3_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markFailed(id);
    payouts.retry(id);
    expect(payouts.request('w1', 2_000).ok).toBe(true);
  });

  it('checks the minimum before the limit and the limit before the wallet', () => {
    const payouts = service(500);
    expect(payouts.request('w1', 99)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT' },
    });
    expect(payouts.request('missing', 501)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
    });
    wallets.open('empty');
    expect(payouts.request('empty', 501)).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_LIMIT_EXCEEDED' },
    });
    expect(payouts.request('empty', 500)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS' },
    });
  });
});
