import { describe, expect, it } from 'vitest';
import { createLedger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import type { PayoutStatus } from '../../src/payouts/status.js';
import { createWalletStore } from '../../src/wallet/wallet.js';

const clock = () => new Date('2025-07-01T08:00:00Z');
const WALLETS = ['w1', 'w2'] as const;
const DEPOSITED = 10_000;
const RESERVING: readonly PayoutStatus[] = ['pending', 'approved', 'processing', 'failed'];

/** Small deterministic PRNG so the sequence is the same on every run. */
function prng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

function setup() {
  const wallets = createWalletStore();
  for (const id of WALLETS) {
    wallets.open(id);
    wallets.deposit(id, DEPOSITED);
  }
  const ledger = createLedger({ clock });
  const payouts = createPayoutService({ wallets, ledger, clock });
  const ids: string[] = [];

  /** Deposited = balance + reserved by open payouts + paid out per the ledger. */
  const expectBalanced = (): void => {
    for (const walletId of WALLETS) {
      const wallet = wallets.get(walletId);
      if (!wallet.ok) throw new Error(wallet.error.message);
      const reserved = ids
        .map((id) => payouts.get(id))
        .filter((p) => p?.walletId === walletId && RESERVING.includes(p.status))
        .reduce((sum, p) => sum + (p?.amount ?? 0), 0);
      const paidOut = -ledger.balance(walletId);
      expect(wallet.value.balance + reserved + paidOut).toBe(DEPOSITED);
    }
  };

  return { payouts, ids, expectBalanced };
}

describe('payout books', () => {
  it('stay balanced when a paid payout is cancelled', () => {
    const { payouts, ids, expectBalanced } = setup();
    const created = payouts.request('w1', 2_500);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    ids.push(id);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markPaid(id);
    expect(payouts.cancel(id)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', from: 'paid', to: 'cancelled' },
    });
    expect(payouts.get(id)?.status).toBe('paid');
    expectBalanced();
  });

  it('stay balanced after every call in a long mixed sequence', () => {
    const { payouts, ids, expectBalanced } = setup();
    const random = prng(271);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const amount = (): number => pick([0, 50, 99, 100, 500, 1_234, 3_000, 9_999, 20_000]);
    const target = (): string => (ids.length === 0 || random() < 0.05 ? 'po_404' : pick(ids));

    const actions: ((service: PayoutService) => void)[] = [
      (s) => {
        const r = s.request(pick(WALLETS), amount());
        if (r.ok) ids.push(r.value.id);
      },
      (s) => s.amend(target(), amount()),
      (s) => s.approve(target()),
      (s) => s.startProcessing(target()),
      (s) => s.markPaid(target()),
      (s) => s.markFailed(target()),
      (s) => s.retry(target()),
      (s) => s.cancel(target()),
    ];

    for (let step = 0; step < 2_000; step++) {
      pick(actions)(payouts);
      expectBalanced();
    }
    expect(ids.length).toBeGreaterThan(10);
  });
});
