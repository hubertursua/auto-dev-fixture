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
        settlesOn: '2025-07-02',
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

describe('payout settlement date', () => {
  let now: Date;
  let wallets: WalletStore;
  let ledger: Ledger;

  const service = (config = withOverrides()): PayoutService =>
    createPayoutService({ wallets, ledger, clock: () => now, config });

  const settlesOn = (at: string, config = withOverrides()): string => {
    now = new Date(at);
    const result = service(config).request('w1', 100);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.settlesOn;
  };

  beforeEach(() => {
    now = new Date('2025-07-01T08:00:00Z');
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock: () => now });
  });

  it('settles on the next business day for a request before the cutoff', () => {
    expect(settlesOn('2025-07-01T08:00:00Z')).toBe('2025-07-02'); // Tuesday
    expect(settlesOn('2025-07-11T14:59:59.999Z')).toBe('2025-07-14'); // Friday → Monday
  });

  it('counts a request at or after the cutoff as made on the next business day', () => {
    expect(settlesOn('2025-07-01T15:00:00Z')).toBe('2025-07-03'); // Tuesday → Thursday
    expect(settlesOn('2025-07-11T15:00:00Z')).toBe('2025-07-15'); // Friday → Tuesday
    expect(settlesOn('2025-07-11T23:59:59Z')).toBe('2025-07-15');
  });

  it('counts a weekend request as made on the next business day', () => {
    expect(settlesOn('2025-07-12T09:00:00Z')).toBe('2025-07-15'); // Saturday
    expect(settlesOn('2025-07-13T09:00:00Z')).toBe('2025-07-15'); // Sunday
  });

  it('skips configured holidays', () => {
    const holidays = withOverrides({ holidays: ['2025-07-04', '2025-07-07'] });
    // Thursday morning: settles after Friday and Monday holidays.
    expect(settlesOn('2025-07-03T09:00:00Z', holidays)).toBe('2025-07-08');
    // Request on a holiday counts as made on Tuesday the 8th.
    expect(settlesOn('2025-07-04T09:00:00Z', holidays)).toBe('2025-07-09');
  });

  it('uses the configured cutoff hour', () => {
    const early = withOverrides({ settlementCutoffHour: 9 });
    expect(settlesOn('2025-07-01T08:59:59Z', early)).toBe('2025-07-02');
    expect(settlesOn('2025-07-01T09:00:00Z', early)).toBe('2025-07-03');
  });

  it('keeps the settlement date through every later status change', () => {
    const payouts = service();
    const request = (): string => {
      const result = payouts.request('w1', 100);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.settlesOn).toBe('2025-07-02');
      return result.value.id;
    };
    const later = (): void => {
      now = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    };

    const retried = request();
    const cancelled = request();
    const steps = [
      [retried, 'approve'],
      [retried, 'startProcessing'],
      [retried, 'markFailed'],
      [retried, 'retry'],
      [retried, 'approve'],
      [retried, 'startProcessing'],
      [retried, 'markPaid'],
      [cancelled, 'cancel'],
    ] as const;
    for (const [id, step] of steps) {
      later();
      const result = payouts[step](id);
      expect(result).toMatchObject({ ok: true, value: { settlesOn: '2025-07-02' } });
      expect(payouts.get(id)?.settlesOn).toBe('2025-07-02');
    }
  });
});
