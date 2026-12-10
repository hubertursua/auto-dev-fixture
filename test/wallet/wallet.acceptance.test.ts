import { beforeEach, describe, expect, it } from 'vitest';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

describe('withdrawing from a wallet: acceptance', () => {
  let wallets: WalletStore;

  const holding = (walletId: string, amount: number): void => {
    wallets.open(walletId);
    wallets.deposit(walletId, amount);
  };

  beforeEach(() => {
    wallets = createWalletStore();
  });

  it('words a refused withdrawal as what was asked for and what is available', () => {
    holding('w1', 1_200);

    expect(wallets.withdraw('w1', 5_000)).toMatchObject({
      ok: false,
      error: { message: 'wallet w1 cannot cover 5000: only 1200 available' },
    });
    expect(wallets.get('w1')).toEqual({ ok: true, value: { id: 'w1', balance: 1_200 } });
  });

  it('writes plain integers in the refusal when one unit over the balance', () => {
    holding('w1', 1_000);

    expect(wallets.withdraw('w1', 1_001)).toMatchObject({
      ok: false,
      error: { message: 'wallet w1 cannot cover 1001: only 1000 available' },
    });
    expect(wallets.get('w1')).toEqual({ ok: true, value: { id: 'w1', balance: 1_000 } });
  });

  it('says only 0 available when the wallet is empty', () => {
    wallets.open('w2');

    expect(wallets.withdraw('w2', 1)).toMatchObject({
      ok: false,
      error: { message: 'wallet w2 cannot cover 1: only 0 available' },
    });
  });

  it('refuses a zero withdrawal from an empty wallet as an invalid amount', () => {
    wallets.open('w2');

    expect(wallets.withdraw('w2', 0)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_AMOUNT' },
    });
  });

  it('returns exactly the code, message, available and requested fields on a refusal', () => {
    holding('w1', 1_200);

    expect(wallets.withdraw('w1', 5_000)).toStrictEqual({
      ok: false,
      error: {
        code: 'INSUFFICIENT_FUNDS',
        message: 'wallet w1 cannot cover 5000: only 1200 available',
        available: 1_200,
        requested: 5_000,
      },
    });
  });

  it('still reports a missing wallet as not found rather than short of funds', () => {
    expect(wallets.withdraw('nope', 10)).toMatchObject({
      ok: false,
      error: { code: 'WALLET_NOT_FOUND', message: 'wallet nope does not exist' },
    });
  });

  it('lowers the balance when the withdrawal is covered', () => {
    holding('w1', 1_000);

    expect(wallets.withdraw('w1', 400)).toEqual({ ok: true, value: { id: 'w1', balance: 600 } });
  });

  it('lets the whole balance be withdrawn', () => {
    holding('w1', 1_000);

    expect(wallets.withdraw('w1', 1_000)).toEqual({ ok: true, value: { id: 'w1', balance: 0 } });
  });
});
