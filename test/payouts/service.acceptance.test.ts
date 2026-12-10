import { beforeEach, describe, expect, it, vi } from 'vitest';
import { withOverrides, type Config } from '../../src/config.js';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const requestedAt = new Date('2025-07-01T08:00:00Z');
const clock = () => requestedAt;

describe('payout maximum', () => {
  let wallets: WalletStore;
  let ledger: Ledger;

  const fund = (amount: number): void => {
    wallets.open('w1');
    wallets.deposit('w1', amount);
  };

  const service = (config?: Config): PayoutService =>
    createPayoutService({ wallets, ledger, clock, ...(config === undefined ? {} : { config }) });

  const balance = (): number => {
    const wallet = wallets.get('w1');
    if (!wallet.ok) throw new Error(wallet.error.message);
    return wallet.value.balance;
  };

  beforeEach(() => {
    wallets = createWalletStore();
    ledger = createLedger({ clock });
  });

  it('refuses one unit above the maximum, reporting both amounts, and accepts the maximum', () => {
    fund(2_000_000);
    const payouts = service();

    const refused = payouts.request('w1', 1_000_001);

    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT', maximum: 1_000_000, requested: 1_000_001 },
    });
    expect(refused.ok ? '' : refused.error.message).toMatch(/\S/);
    expect(payouts.request('w1', 1_000_000)).toMatchObject({
      ok: true,
      value: { walletId: 'w1', amount: 1_000_000, status: 'pending' },
    });
  });

  it('accepts a request for exactly the default maximum', () => {
    fund(2_000_000);

    expect(service().request('w1', 1_000_000)).toMatchObject({
      ok: true,
      value: { amount: 1_000_000, status: 'pending' },
    });
    expect(balance()).toBe(1_000_000);
  });

  it('reports a fractional or infinite amount as invalid, not as above the maximum', () => {
    fund(2_000_000);
    const payouts = service();

    for (const amount of [1_000_000.5, Number.POSITIVE_INFINITY]) {
      expect(payouts.request('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
  });

  it('refuses above the maximum rather than for missing funds or a missing wallet', () => {
    fund(10_000);
    const payouts = service();

    expect(payouts.request('w1', 1_000_001)).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT' },
    });
    expect(balance()).toBe(10_000);
    expect(payouts.listOpen()).toEqual([]);
    expect(payouts.request('missing', 1_000_001)).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT' },
    });
  });

  it('reserves nothing when a wallet that could cover the amount asks for more than the maximum', () => {
    fund(2_000_000);
    const payouts = service();

    expect(payouts.request('w1', 1_500_000)).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT' },
    });
    expect(balance()).toBe(2_000_000);
    expect(payouts.listOpen()).toEqual([]);
  });

  it('enforces a lowered maximum from its configuration', () => {
    fund(10_000);
    const payouts = service(withOverrides({ maxPayoutAmount: 5_000 }));

    expect(payouts.request('w1', 5_001)).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT', maximum: 5_000, requested: 5_001 },
    });
    expect(payouts.request('w1', 5_000)).toMatchObject({
      ok: true,
      value: { amount: 5_000, status: 'pending' },
    });
  });

  it('enforces a raised maximum from its configuration instead of the default', () => {
    fund(2_000_000);
    const payouts = service(withOverrides({ maxPayoutAmount: 2_000_000 }));

    expect(payouts.request('w1', 2_000_001)).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT', maximum: 2_000_000, requested: 2_000_001 },
    });
    expect(payouts.request('w1', 1_500_000)).toMatchObject({
      ok: true,
      value: { amount: 1_500_000, status: 'pending' },
    });
  });

  it('leaves no money moved and no payout to approve after refusing an over-maximum request', () => {
    fund(2_000_000);
    const payouts = service();

    expect(payouts.request('w1', 1_000_001)).toMatchObject({
      ok: false,
      error: { code: 'ABOVE_MAXIMUM_PAYOUT' },
    });
    expect(balance()).toBe(2_000_000);
    expect(payouts.listOpen()).toEqual([]);
    expect(payouts.approve('po_1')).toMatchObject({
      ok: false,
      error: { code: 'PAYOUT_NOT_FOUND' },
    });
  });

  it('performs no wallet operation when refusing an over-maximum request', () => {
    fund(2_000_000);
    const operations = [
      vi.spyOn(wallets, 'open'),
      vi.spyOn(wallets, 'get'),
      vi.spyOn(wallets, 'deposit'),
      vi.spyOn(wallets, 'withdraw'),
    ];
    const payouts = service();

    for (const walletId of ['w1', 'missing']) {
      expect(payouts.request(walletId, 1_000_001)).toMatchObject({
        ok: false,
        error: { code: 'ABOVE_MAXIMUM_PAYOUT' },
      });
    }
    for (const operation of operations) {
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it('refuses a fractional or infinite amount and leaves the wallet balance unchanged', () => {
    fund(2_000_000);
    const payouts = service();

    for (const amount of [Number.POSITIVE_INFINITY, 1_000_000.5]) {
      expect(payouts.request('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expect(balance()).toBe(2_000_000);
    }
  });

  it('keeps every amount that is not a positive safe integer away from the wallet', () => {
    fund(2_000_000);
    const withdraw = vi.spyOn(wallets, 'withdraw');
    const payouts = service();
    const malformed = [
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      1_000.5,
      0,
      -1_000_001,
    ];

    for (const amount of malformed) {
      expect(payouts.request('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
    expect(withdraw).not.toHaveBeenCalled();
  });
});
