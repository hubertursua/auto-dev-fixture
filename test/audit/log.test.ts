import { beforeEach, describe, expect, it } from 'vitest';
import { createAuditLog, type AuditLog } from '../../src/audit/log.js';
import { createLedger } from '../../src/ledger/ledger.js';
import { createPayoutService, type PayoutService } from '../../src/payouts/service.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';
import { createWalletStore, type WalletStore } from '../../src/wallet/wallet.js';

const at = new Date('2025-07-01T08:00:00Z');
const clock = () => at;

const invoice = (amount: number, reference = 'INV-1'): RecordInput => ({
  context: 'invoice',
  category: 'services',
  amount,
  reference,
});

describe('audit log', () => {
  it('numbers events from 1 and filters by subject', () => {
    const audit = createAuditLog();
    audit.record({ type: 'wallet.opened', subject: 'w1', at });
    audit.record({ type: 'wallet.deposited', subject: 'w2', at, amount: 5 });
    audit.record({ type: 'wallet.withdrawn', subject: 'w1', at, amount: 3 });

    expect(audit.events()).toEqual([
      { sequence: 1, type: 'wallet.opened', subject: 'w1', at },
      { sequence: 2, type: 'wallet.deposited', subject: 'w2', at, amount: 5 },
      { sequence: 3, type: 'wallet.withdrawn', subject: 'w1', at, amount: 3 },
    ]);
    expect(audit.events('w1').map((e) => e.sequence)).toEqual([1, 3]);
    expect(audit.events('nobody')).toEqual([]);
  });

  it('omits amount when there is none', () => {
    const audit = createAuditLog();
    audit.record({ type: 'wallet.opened', subject: 'w1', at });
    expect(audit.events()[0]).not.toHaveProperty('amount');
  });

  it('returns a new array on each call', () => {
    const audit = createAuditLog();
    const first = audit.events();
    first.push({ sequence: 99, type: 'wallet.opened', subject: 'x', at });
    expect(audit.events()).toEqual([]);
    expect(audit.events()).not.toBe(audit.events());
  });
});

describe('wallet auditing', () => {
  it('records opens, deposits and withdrawals with the store clock', () => {
    const audit = createAuditLog();
    const wallets = createWalletStore({ audit, clock });
    wallets.open('w1');
    wallets.deposit('w1', 1_000);
    wallets.withdraw('w1', 400);

    expect(audit.events()).toEqual([
      { sequence: 1, type: 'wallet.opened', subject: 'w1', at },
      { sequence: 2, type: 'wallet.deposited', subject: 'w1', at, amount: 1_000 },
      { sequence: 3, type: 'wallet.withdrawn', subject: 'w1', at, amount: 400 },
    ]);
  });

  it('records nothing for failed calls', () => {
    const audit = createAuditLog();
    const wallets = createWalletStore({ audit, clock });
    wallets.open('w1');
    wallets.open('w1');
    wallets.deposit('w1', -5);
    wallets.deposit('missing', 5);
    wallets.withdraw('w1', 1);
    wallets.withdraw('missing', 1);
    wallets.deposit('w1', 10);

    expect(audit.events().map((e) => [e.sequence, e.type])).toEqual([
      [1, 'wallet.opened'],
      [2, 'wallet.deposited'],
    ]);
  });

  it('works without options', () => {
    const wallets = createWalletStore();
    expect(wallets.open('w1')).toEqual({ ok: true, value: { id: 'w1', balance: 0 } });
  });
});

describe('ledger auditing', () => {
  it('records credits and debits against the entry account', () => {
    const audit = createAuditLog();
    const ledger = createLedger({ audit, clock });
    ledger.append({ account: 'cash', direction: 'credit', amount: 700, description: 'in' });
    ledger.append({ account: 'fees', direction: 'debit', amount: 20, description: 'out' });
    ledger.append({ account: 'fees', direction: 'debit', amount: 0, description: 'bad' });

    expect(audit.events()).toEqual([
      { sequence: 1, type: 'ledger.credited', subject: 'cash', at, amount: 700 },
      { sequence: 2, type: 'ledger.debited', subject: 'fees', at, amount: 20 },
    ]);
  });
});

describe('record auditing', () => {
  it('records each created record with its id and amount', () => {
    const audit = createAuditLog();
    const records = createRecordStore({ audit, clock });
    const single = records.createRecord(invoice(100));
    const batch = records.createRecords([invoice(200, 'INV-2'), invoice(300, 'INV-3')]);

    expect(audit.events()).toEqual([
      { sequence: 1, type: 'record.created', subject: single.id, at, amount: 100 },
      { sequence: 2, type: 'record.created', subject: batch[0]?.id, at, amount: 200 },
      { sequence: 3, type: 'record.created', subject: batch[1]?.id, at, amount: 300 },
    ]);
  });

  it('records nothing when a record or batch is rejected', () => {
    const audit = createAuditLog();
    const records = createRecordStore({ audit, clock });
    expect(() => records.createRecord(invoice(0))).toThrow();
    expect(() => records.createRecords([invoice(10), invoice(-1)])).toThrow();
    expect(audit.events()).toEqual([]);

    records.createRecord(invoice(5));
    expect(audit.events().map((e) => e.sequence)).toEqual([1]);
  });
});

describe('payout auditing', () => {
  let audit: AuditLog;
  let wallets: WalletStore;
  let payouts: PayoutService;
  let now: Date;

  const requested = (amount: number): string => {
    const result = payouts.request('w1', amount);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  };

  beforeEach(() => {
    audit = createAuditLog();
    now = at;
    const tick = () => now;
    wallets = createWalletStore({ audit, clock: tick });
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    const ledger = createLedger({ audit, clock: tick });
    payouts = createPayoutService({ wallets, ledger, clock: tick, audit });
  });

  const typesAfterSetup = (): string[] =>
    audit
      .events()
      .slice(2)
      .map((e) => e.type);

  it('records the withdrawal then the request', () => {
    const id = requested(4_000);
    expect(audit.events().slice(2)).toEqual([
      { sequence: 3, type: 'wallet.withdrawn', subject: 'w1', at, amount: 4_000 },
      { sequence: 4, type: 'payout.requested', subject: id, at, amount: 4_000 },
    ]);
  });

  it('records each status change, with the ledger debit before paid', () => {
    const id = requested(1_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    now = new Date('2025-07-02T09:00:00Z');
    const paid = payouts.markPaid(id);

    expect(typesAfterSetup()).toEqual([
      'wallet.withdrawn',
      'payout.requested',
      'payout.approved',
      'payout.processing',
      'ledger.debited',
      'payout.paid',
    ]);
    expect(audit.events(id).at(-1)).toEqual({
      sequence: 8,
      type: 'payout.paid',
      subject: id,
      at: paid.ok ? paid.value.updatedAt : undefined,
      amount: 1_000,
    });
    expect(audit.events('w1').at(-1)).toMatchObject({ type: 'ledger.debited', amount: 1_000 });
  });

  it('records failure, retry and cancellation with the refund first', () => {
    const id = requested(1_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markFailed(id);
    payouts.retry(id);
    payouts.cancel(id);

    expect(typesAfterSetup()).toEqual([
      'wallet.withdrawn',
      'payout.requested',
      'payout.approved',
      'payout.processing',
      'payout.failed',
      'payout.retried',
      'wallet.deposited',
      'payout.cancelled',
    ]);
    expect(audit.events(id).every((e) => e.amount === 1_000)).toBe(true);
  });

  it('records nothing for rejected requests or moves', () => {
    payouts.request('w1', 50_000);
    payouts.request('missing', 1_000);
    payouts.request('w1', 1);
    payouts.approve('po_404');
    const id = requested(1_000);
    payouts.markPaid(id);

    expect(audit.events().map((e) => e.sequence)).toEqual([1, 2, 3, 4]);
    expect(typesAfterSetup()).toEqual(['wallet.withdrawn', 'payout.requested']);
  });
});
