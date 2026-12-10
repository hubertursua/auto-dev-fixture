import { beforeEach, describe, expect, it } from 'vitest';
import { createWalletStore, withOverrides, type WalletStore } from '../../src/index.js';

describe('minimum deposit under the default configuration', () => {
  let wallets: WalletStore;

  beforeEach(() => {
    wallets = createWalletStore();
    wallets.open('w1');
  });

  it('accepts a deposit of 1 into a store created with no options', () => {
    expect(wallets.deposit('w1', 1)).toEqual({ ok: true, value: { id: 'w1', balance: 1 } });
  });

  it('still reports an invalid amount, not a minimum, for zero, negative and fractional deposits', () => {
    for (const amount of [0, -5, 10.5]) {
      expect(wallets.deposit('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
    expect(wallets.get('w1')).toEqual({ ok: true, value: { id: 'w1', balance: 0 } });
  });
});

describe('a store configured with a minimum deposit of 500', () => {
  let wallets: WalletStore;

  const unchanged = { ok: true, value: { id: 'w1', balance: 1_000 } };

  beforeEach(() => {
    wallets = createWalletStore({ config: withOverrides({ minDepositAmount: 500 }) });
    wallets.open('w1');
    wallets.deposit('w1', 1_000);
  });

  it('refuses a deposit one unit below the minimum and accepts one equal to it', () => {
    expect(wallets.deposit('w1', 499)).toEqual({
      ok: false,
      error: {
        code: 'BELOW_MINIMUM_DEPOSIT',
        message: 'deposits must be at least 500, got 499',
        minimum: 500,
        requested: 499,
      },
    });
    expect(wallets.get('w1')).toEqual(unchanged);
    expect(wallets.deposit('w1', 500)).toEqual({ ok: true, value: { id: 'w1', balance: 1_500 } });
  });

  it('checks the amount before the minimum, and the minimum before the wallet lookup', () => {
    expect(wallets.deposit('w1', 0)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_AMOUNT' },
    });
    expect(wallets.deposit('nope', 499)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_DEPOSIT' },
    });
  });

  it('returns a refused deposit as an error value and credits none of it', () => {
    expect(() => wallets.deposit('w1', 499)).not.toThrow();
    expect(wallets.deposit('w1', 499)).toMatchObject({
      ok: false,
      error: { code: 'BELOW_MINIMUM_DEPOSIT' },
    });
    expect(wallets.get('w1')).toEqual(unchanged);
  });

  it('lets a withdrawal smaller than the minimum deposit through', () => {
    expect(wallets.withdraw('w1', 1)).toEqual({ ok: true, value: { id: 'w1', balance: 999 } });
  });

  it('still reports insufficient funds for a withdrawal over the balance', () => {
    expect(wallets.withdraw('w1', 1_001)).toMatchObject({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS', available: 1_000, requested: 1_001 },
    });
    expect(wallets.get('w1')).toEqual(unchanged);
  });

  it('keeps the invalid amount and missing wallet errors on withdrawals', () => {
    for (const amount of [0, -5, 10.5]) {
      expect(wallets.withdraw('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
    expect(wallets.withdraw('nope', 1)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND' },
    });
    expect(wallets.get('w1')).toEqual(unchanged);
  });

  it('refuses a fractional, zero or negative refund and a refund to an unknown wallet', () => {
    for (const amount of [10.5, 0, -200]) {
      expect(wallets.refund('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
    expect(wallets.get('w1')).toEqual(unchanged);
    expect(wallets.refund('nope', 200)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND' },
    });
  });

  it('refuses a refund that is not a safe integer', () => {
    for (const amount of [Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(wallets.refund('w1', amount)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_AMOUNT' },
      });
    }
    expect(wallets.get('w1')).toEqual(unchanged);
  });
});
