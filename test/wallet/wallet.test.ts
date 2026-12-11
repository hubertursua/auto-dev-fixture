import { beforeEach, describe, expect, it } from 'vitest';
import { withOverrides } from '../../src/config.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

describe('wallet store', () => {
  let wallets: WalletStore;

  beforeEach(() => {
    wallets = createWalletStore();
    wallets.open('w1');
  });

  it('opens a wallet with a zero balance', () => {
    expect(wallets.get('w1')).toEqual({
      ok: true,
      value: { id: 'w1', currency: 'USD', balance: 0 },
    });
  });

  it('refuses to open the same wallet twice', () => {
    expect(wallets.open('w1')).toMatchObject({ ok: false, error: { code: 'WALLET_EXISTS' } });
  });

  it('reports a missing wallet', () => {
    expect(wallets.get('nope')).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND', walletId: 'nope' },
    });
  });

  describe('deposit', () => {
    it('adds to the balance', () => {
      wallets.deposit('w1', 500);
      expect(wallets.deposit('w1', 250)).toEqual({
        ok: true,
        value: { id: 'w1', currency: 'USD', balance: 750 },
      });
    });

    it('rejects a non-positive amount and leaves the balance alone', () => {
      wallets.deposit('w1', 100);
      expect(wallets.deposit('w1', 0)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expect(wallets.get('w1')).toMatchObject({ value: { balance: 100 } });
    });

    it('rejects a deposit into a missing wallet', () => {
      expect(wallets.deposit('nope', 100)).toMatchObject({
        ok: false,
        error: { code: 'WALLET_NOT_FOUND' },
      });
    });
  });

  describe('withdraw', () => {
    beforeEach(() => {
      wallets.deposit('w1', 1_000);
    });

    it('takes from the balance', () => {
      expect(wallets.withdraw('w1', 400)).toEqual({
        ok: true,
        value: { id: 'w1', currency: 'USD', balance: 600 },
      });
    });

    it('rejects an invalid amount or a missing wallet', () => {
      expect(wallets.withdraw('w1', 10.5)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
      expect(wallets.withdraw('nope', 10)).toMatchObject({
        ok: false,
        error: { code: 'WALLET_NOT_FOUND' },
      });
    });

    it('allows withdrawing the whole balance', () => {
      expect(wallets.withdraw('w1', 1_000)).toEqual({
        ok: true,
        value: { id: 'w1', currency: 'USD', balance: 0 },
      });
    });

    it('returns INSUFFICIENT_FUNDS one unit over the balance', () => {
      expect(wallets.withdraw('w1', 1_001)).toEqual({
        ok: false,
        error: {
          code: 'INSUFFICIENT_FUNDS',
          message: 'wallet w1 has 1000 available, 1001 requested',
          available: 1_000,
          requested: 1_001,
        },
      });
      expect(wallets.get('w1')).toMatchObject({ value: { balance: 1_000 } });
    });
  });

  describe('currencies', () => {
    const config = withOverrides({ currencies: ['EUR', 'JPY'] });

    it('opens a wallet in the default currency or the one given', () => {
      const store = createWalletStore({ config });
      expect(store.open('eur')).toEqual({
        ok: true,
        value: { id: 'eur', currency: 'EUR', balance: 0 },
      });
      expect(store.open('jpy', 'JPY')).toMatchObject({ ok: true, value: { currency: 'JPY' } });
      expect(store.deposit('jpy', 500)).toEqual({
        ok: true,
        value: { id: 'jpy', currency: 'JPY', balance: 500 },
      });
      expect(store.get('eur')).toMatchObject({ value: { currency: 'EUR' } });
    });

    it('rejects an unsupported currency and opens nothing', () => {
      const store = createWalletStore({ config });
      expect(store.open('usd', 'USD')).toEqual({
        ok: false,
        error: {
          code: 'UNSUPPORTED_CURRENCY',
          message: 'currency USD is not supported',
          currency: 'USD',
        },
      });
      expect(store.get('usd')).toMatchObject({ ok: false, error: { code: 'WALLET_NOT_FOUND' } });
      expect(store.open('usd').ok).toBe(true);
    });
  });
});
