import { describe, expect, it } from 'vitest';
import { createLedger, type Ledger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const clock = () => new Date('2025-07-01T08:00:00Z');
const WALLETS = ['w1', 'w2'] as const;
const DEPOSITED = 10_000;
const RESERVING = ['pending', 'approved', 'processing', 'failed'];

/** Small deterministic PRNG (mulberry32) so failures are reproducible from the seed. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Deposited = balance + reserved by open payouts + paid out (ledger debits minus credits). */
function expectBalancedBooks(
  wallets: WalletStore,
  ledger: Ledger,
  payouts: PayoutService,
  ids: readonly string[],
): void {
  for (const walletId of WALLETS) {
    const wallet = wallets.get(walletId);
    if (!wallet.ok) throw new Error(wallet.error.message);
    const reserved = ids
      .map((id) => payouts.get(id))
      .filter((p) => p !== undefined && p.walletId === walletId && RESERVING.includes(p.status))
      .reduce((total, p) => total + (p?.amount ?? 0), 0);
    const paidOut = -ledger.balance(walletId);
    expect(wallet.value.balance + reserved + paidOut).toBe(DEPOSITED);
  }
}

describe('payout books', () => {
  it.each(Array.from({ length: 50 }, (_, i) => i + 1))(
    'balance after every step of random sequence %i',
    (seed) => {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
      const amount = (): number =>
        pick([0, -5, 12.5, 99, 100, pick([150, 1_000, 2_500, 4_000, 9_999, 10_001])]);

      const wallets = createWalletStore();
      for (const walletId of WALLETS) {
        wallets.open(walletId);
        wallets.deposit(walletId, DEPOSITED);
      }
      const ledger = createLedger({ clock });
      const payouts = createPayoutService({ wallets, ledger, clock });
      const ids: string[] = [];
      const anyId = (): string => (ids.length === 0 || next() < 0.05 ? 'po_404' : pick(ids));

      for (let step = 0; step < 200; step++) {
        const op = pick([
          'request',
          'amend',
          'approve',
          'startProcessing',
          'markPaid',
          'markFailed',
          'retry',
          'cancel',
        ] as const);
        if (op === 'request') {
          const result = payouts.request(pick([...WALLETS, 'missing']), amount());
          if (result.ok) ids.push(result.value.id);
        } else if (op === 'amend') {
          payouts.amend(anyId(), amount());
        } else {
          payouts[op](anyId());
        }
        expectBalancedBooks(wallets, ledger, payouts, ids);
      }
    },
  );
});
