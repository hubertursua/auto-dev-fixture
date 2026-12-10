import { beforeEach, describe, expect, it } from 'vitest';
import {
  createLedger,
  createPayoutService,
  createWalletStore,
  withOverrides,
  type PayoutService,
  type WalletStore,
} from '../../src/index.js';

describe('cancelling a payout smaller than the minimum deposit', () => {
  let wallets: WalletStore;
  let payouts: PayoutService;
  let id: string;

  const wallet = (balance: number) => ({ ok: true, value: { id: 'w1', balance } });
  const cancelled = { ok: true, value: { status: 'cancelled' } };

  beforeEach(() => {
    wallets = createWalletStore({ config: withOverrides({ minDepositAmount: 5_000 }) });
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    payouts = createPayoutService({ wallets, ledger: createLedger() });
    const requested = payouts.request('w1', 200);
    if (!requested.ok) throw new Error(requested.error.message);
    id = requested.value.id;
    expect(wallets.get('w1')).toEqual(wallet(9_800));
    // The premise of every case here: 200 is too small to be deposited.
    expect(wallets.deposit('w1', 200)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_DEPOSIT' },
    });
  });

  it('returns the full amount to the wallet from an approved payout', () => {
    payouts.approve(id);
    expect(payouts.cancel(id)).toMatchObject(cancelled);
    expect(wallets.get('w1')).toEqual(wallet(10_000));
  });

  it('returns the full amount to the wallet from a failed payout', () => {
    payouts.approve(id);
    payouts.startProcessing(id);
    expect(payouts.markFailed(id)).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(payouts.cancel(id)).toMatchObject(cancelled);
    expect(wallets.get('w1')).toEqual(wallet(10_000));
  });

  it('returns the full amount to the wallet from a pending payout', () => {
    expect(payouts.cancel(id)).toMatchObject(cancelled);
    expect(wallets.get('w1')).toEqual(wallet(10_000));
  });
});
