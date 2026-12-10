import { beforeEach, describe, expect, it } from 'vitest';
import { createLedger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const clock = () => new Date('2025-07-01T08:00:00Z');

describe('requesting a payout: acceptance', () => {
  let wallets: WalletStore;
  let payouts: PayoutService;

  beforeEach(() => {
    wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    payouts = createPayoutService({ wallets, ledger: createLedger({ clock }), clock });
  });

  it('returns the reworded insufficient funds error and creates no payout', () => {
    expect(payouts.request('w1', 10_001)).toStrictEqual({
      ok: false,
      error: {
        code: 'INSUFFICIENT_FUNDS',
        message: 'wallet w1 cannot cover 10001: only 10000 available',
        available: 10_000,
        requested: 10_001,
      },
    });
    expect(payouts.listOpen()).toEqual([]);
    expect(wallets.get('w1')).toEqual({ ok: true, value: { id: 'w1', balance: 10_000 } });
  });

  it('creates a pending payout for exactly the whole balance', () => {
    expect(payouts.request('w1', 10_000)).toMatchObject({
      ok: true,
      value: { walletId: 'w1', amount: 10_000, status: 'pending' },
    });
    expect(wallets.get('w1')).toEqual({ ok: true, value: { id: 'w1', balance: 0 } });
  });
});
