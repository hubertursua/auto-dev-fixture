import { describe, expect, it } from 'vitest';
import { createLedger } from '../../src/ledger/ledger.js';
import { createPayoutService } from '../../src/payouts/service.js';
import type { PayoutStatus } from '../../src/payouts/status.js';
import { createWalletStore } from '../../src/wallet/wallet.js';

/** Small deterministic PRNG so a failure is reproducible from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WALLETS = ['w1', 'w2'];
const OPEN_STATUSES: readonly PayoutStatus[] = ['pending', 'approved', 'processing', 'failed'];
const AMOUNTS = [0, -1, 1.5, 50, 99, 100, 101, 500, 1_000, 2_500, 5_000, 20_000];
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

describe('payout books', () => {
  it.each(SEEDS)('balance after any sequence of operations (seed %i)', (seed) => {
    const random = mulberry32(seed);
    const pick = <T>(items: readonly T[]): T => {
      const item = items[Math.floor(random() * items.length)];
      if (item === undefined) throw new Error('empty list');
      return item;
    };

    const wallets = createWalletStore();
    const ledger = createLedger();
    const payouts = createPayoutService({ wallets, ledger });
    const deposited = new Map<string, number>();
    const ids: string[] = ['po_404'];

    const deposit = (walletId: string, amount: number): void => {
      wallets.deposit(walletId, amount);
      deposited.set(walletId, (deposited.get(walletId) ?? 0) + amount);
    };

    for (const walletId of WALLETS) {
      wallets.open(walletId);
      deposit(walletId, 10_000);
    }

    const checkBooks = (): void => {
      for (const walletId of WALLETS) {
        const wallet = wallets.get(walletId);
        if (!wallet.ok) throw new Error(wallet.error.message);
        let reserved = 0;
        for (const id of ids) {
          const payout = payouts.get(id);
          if (payout?.walletId === walletId && OPEN_STATUSES.includes(payout.status)) {
            reserved += payout.amount;
          }
        }
        const paidOut = -ledger.balance(walletId);
        expect(wallet.value.balance + reserved + paidOut).toBe(deposited.get(walletId));
      }
    };

    for (let step = 0; step < 200; step++) {
      const id = pick(ids);
      switch (Math.floor(random() * 9)) {
        case 0: {
          const result = payouts.request(pick([...WALLETS, 'missing']), pick(AMOUNTS));
          if (result.ok) ids.push(result.value.id);
          break;
        }
        case 1:
          payouts.amend(id, pick(AMOUNTS));
          break;
        case 2:
          payouts.approve(id);
          break;
        case 3:
          payouts.startProcessing(id);
          break;
        case 4:
          payouts.markPaid(id);
          break;
        case 5:
          payouts.markFailed(id);
          break;
        case 6:
          payouts.retry(id);
          break;
        case 7:
          payouts.cancel(id);
          break;
        default:
          deposit(pick(WALLETS), pick([100, 1_000, 5_000]));
      }
      checkBooks();
    }
  });

  it('does not refund a payout that has already been paid', () => {
    const wallets = createWalletStore();
    const ledger = createLedger();
    const payouts = createPayoutService({ wallets, ledger });
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    const created = payouts.request('w1', 4_000);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(wallets.get('w1')).toMatchObject({ ok: true, value: { balance: 6_000 } });
    expect(ledger.balance('w1')).toBe(-4_000);
  });
});
