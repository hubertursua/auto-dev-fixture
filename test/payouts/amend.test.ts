import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import type { Payout } from '../../src/payouts/status.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const amendedAt = new Date('2025-07-01T09:30:00Z');

describe('amending a payout', () => {
  let now: Date;
  const clock = () => now;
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

  const expectUnchanged = (id: string, before: Payout | undefined, walletBalance: number) => {
    expect(payouts.get(id)).toEqual(before);
    expect(balance()).toBe(walletBalance);
  };

  beforeEach(() => {
    now = requestedAt;
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    ledger = createLedger({ clock });
    payouts = createPayoutService({ wallets, ledger, clock });
  });

  it('raises a pending payout and reserves the difference', () => {
    const id = requested(2_000);
    now = amendedAt;
    expect(payouts.amend(id, 3_500)).toEqual({
      ok: true,
      value: {
        id,
        walletId: 'w1',
        amount: 3_500,
        status: 'pending',
        requestedAt,
        updatedAt: amendedAt,
      },
    });
    expect(payouts.get(id)?.amount).toBe(3_500);
    expect(balance()).toBe(6_500);
  });

  it('lowers an approved payout and returns the difference', () => {
    const id = requested(4_000);
    payouts.approve(id);
    now = amendedAt;
    expect(payouts.amend(id, 1_500)).toMatchObject({
      ok: true,
      value: { id, amount: 1_500, status: 'approved', requestedAt, updatedAt: amendedAt },
    });
    expect(balance()).toBe(8_500);
  });

  it('accepts the same amount without moving funds', () => {
    const id = requested(2_000);
    now = amendedAt;
    expect(payouts.amend(id, 2_000)).toMatchObject({
      ok: true,
      value: { amount: 2_000, updatedAt: amendedAt },
    });
    expect(balance()).toBe(8_000);
  });

  it('allows a raise that uses the whole available balance', () => {
    const id = requested(2_000);
    expect(payouts.amend(id, 10_000).ok).toBe(true);
    expect(balance()).toBe(0);
  });

  it('uses the amended amount when paid', () => {
    const id = requested(2_000);
    payouts.amend(id, 2_700);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(ledger.entries('w1')).toMatchObject([{ direction: 'debit', amount: 2_700 }]);
    expect(balance()).toBe(7_300);
  });

  it('uses the amended amount when cancelled', () => {
    const id = requested(2_000);
    payouts.approve(id);
    payouts.amend(id, 600);
    payouts.cancel(id);
    expect(balance()).toBe(10_000);
  });

  it.each([0, -100, 150.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the invalid amount %s',
    (amount) => {
      const id = requested(2_000);
      const before = payouts.get(id);
      expect(payouts.amend(id, amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expectUnchanged(id, before, 8_000);
    },
  );

  it('rejects an amount under the configured minimum', () => {
    const strict = createPayoutService({
      wallets,
      ledger,
      clock,
      config: withOverrides({ minPayoutAmount: 1_000 }),
    });
    const created = strict.request('w1', 2_000);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    expect(strict.amend(id, 999)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_PAYOUT', minimum: 1_000, requested: 999 },
    });
    expect(strict.get(id)?.amount).toBe(2_000);
    expect(balance()).toBe(8_000);
    expect(strict.amend(id, 1_000).ok).toBe(true);
  });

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
  ] as const)('refuses to amend a %s payout', (status, steps) => {
    const id = requested(2_000);
    for (const step of steps) payouts[step](id);
    const before = payouts.get(id);
    const walletBalance = balance();
    expect(payouts.amend(id, 3_000)).toEqual({
      ok: false,
      error: {
        code: 'NOT_AMENDABLE',
        message: `payout ${id} is ${status} and can no longer be amended`,
        payoutId: id,
        status,
      },
    });
    expectUnchanged(id, before, walletBalance);
  });

  it('passes INSUFFICIENT_FUNDS through from the wallet for an uncovered raise', () => {
    const id = requested(2_000);
    const before = payouts.get(id);
    expect(payouts.amend(id, 10_001)).toEqual({
      ok: false,
      error: {
        code: 'INSUFFICIENT_FUNDS',
        message: 'wallet w1 has 8000 available, 8001 requested',
        available: 8_000,
        requested: 8_001,
      },
    });
    expectUnchanged(id, before, 8_000);
  });

  it('runs the checks in order', () => {
    const id = requested(2_000);
    payouts.cancel(id);
    // An invalid amount is reported before anything else.
    expect(payouts.amend('po_404', 0)).toMatchObject({ error: { code: 'INVALID_AMOUNT' } });
    // Below minimum is reported before an unknown id or a non-amendable status.
    expect(payouts.amend('po_404', 50)).toMatchObject({ error: { code: 'BELOW_MINIMUM_PAYOUT' } });
    expect(payouts.amend(id, 50)).toMatchObject({ error: { code: 'BELOW_MINIMUM_PAYOUT' } });
    // A non-amendable status is reported before insufficient funds.
    expect(payouts.amend(id, 1_000_000)).toMatchObject({ error: { code: 'NOT_AMENDABLE' } });
  });
});
