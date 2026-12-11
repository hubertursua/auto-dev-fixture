import { describe, expect, it } from 'vitest';
import { createLedger } from '../../src/ledger/ledger.js';
import { createPayoutService } from '../../src/payouts/service.js';
import { createWalletStore } from '../../src/wallet/wallet.js';

/** Small deterministic PRNG (mulberry32) so failures are reproducible. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WALLETS = ['w1', 'w2', 'w3'];
const OPS = [
  'request',
  'amend',
  'approve',
  'startProcessing',
  'markPaid',
  'markFailed',
  'retry',
  'cancel',
] as const;
const AMOUNTS = [0, -5, 1.5, 50, 99, 100, 250, 1_000, 3_333, 9_999, 50_000];

describe('payout books', () => {
  it.each(Array.from({ length: 50 }, (_, i) => i + 1))(
    'balance after every call in a random sequence (seed %i)',
    (seed) => {
      const random = rng(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;

      const wallets = createWalletStore();
      const ledger = createLedger();
      const payouts = createPayoutService({ wallets, ledger });
      const deposited = new Map<string, number>();
      for (const id of WALLETS) {
        wallets.open(id);
        const amount = 5_000 + Math.floor(random() * 10_000);
        wallets.deposit(id, amount);
        deposited.set(id, amount);
      }
      const ids: string[] = [];

      const checkBooks = () => {
        const open = payouts.listOpen();
        for (const walletId of WALLETS) {
          const wallet = wallets.get(walletId);
          if (!wallet.ok) throw new Error(wallet.error.message);
          const reserved = open
            .filter((p) => p.walletId === walletId)
            .reduce((sum, p) => sum + p.amount, 0);
          const paidOut = -ledger.balance(walletId);
          expect(wallet.value.balance + reserved + paidOut).toBe(deposited.get(walletId));
        }
      };

      for (let step = 0; step < 300; step++) {
        const op = pick(OPS);
        const payoutId = ids.length > 0 && random() < 0.9 ? pick(ids) : 'po_missing';
        if (op === 'request') {
          const result = payouts.request(pick([...WALLETS, 'missing']), pick(AMOUNTS));
          if (result.ok) ids.push(result.value.id);
        } else if (op === 'amend') {
          payouts.amend(payoutId, pick(AMOUNTS));
        } else {
          payouts[op](payoutId);
        }
        checkBooks();
      }
    },
  );

  it('does not let a paid payout be cancelled back into the wallet', () => {
    const wallets = createWalletStore();
    wallets.open('w1');
    wallets.deposit('w1', 1_000);
    const ledger = createLedger();
    const payouts = createPayoutService({ wallets, ledger });
    const created = payouts.request('w1', 400);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    const wallet = wallets.get('w1');
    expect(wallet.ok && wallet.value.balance).toBe(600);
    expect(ledger.balance('w1')).toBe(-400);
  });
});
