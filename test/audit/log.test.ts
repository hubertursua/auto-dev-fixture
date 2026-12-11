import { describe, expect, it } from 'vitest';
import { createAuditLog, type AuditLog } from '../../src/audit/log.js';
import { createLedger } from '../../src/ledger/ledger.js';
import { createPayoutService } from '../../src/payouts/service.js';
import { createRecordStore, type RecordInput } from '../../src/records/store.js';
import { createWalletStore } from '../../src/wallet/wallet.js';

const at = new Date('2025-07-01T08:00:00Z');
const clock = () => at;

const types = (audit: AuditLog): string[] => audit.events().map((event) => event.type);

describe('audit log', () => {
  it('numbers events from 1 in the order they are recorded', () => {
    const audit = createAuditLog();
    audit.record({ type: 'wallet.opened', subject: 'w1', at });
    audit.record({ type: 'wallet.deposited', subject: 'w1', at, amount: 500 });
    expect(audit.events()).toEqual([
      { sequence: 1, type: 'wallet.opened', subject: 'w1', at },
      { sequence: 2, type: 'wallet.deposited', subject: 'w1', at, amount: 500 },
    ]);
  });

  it('filters by subject and returns a new array each call', () => {
    const audit = createAuditLog();
    audit.record({ type: 'wallet.opened', subject: 'w1', at });
    audit.record({ type: 'wallet.opened', subject: 'w2', at });
    expect(audit.events('w2')).toEqual([{ sequence: 2, type: 'wallet.opened', subject: 'w2', at }]);
    expect(audit.events('nope')).toEqual([]);
    const first = audit.events();
    first.pop();
    expect(audit.events()).toHaveLength(2);
    expect(audit.events()).not.toBe(audit.events());
  });

  it('omits amount on events without one', () => {
    const audit = createAuditLog();
    audit.record({ type: 'wallet.opened', subject: 'w1', at });
    expect(audit.events()[0]).not.toHaveProperty('amount');
  });
});

describe('wallet store auditing', () => {
  it('records opens, deposits and withdrawals', () => {
    const audit = createAuditLog();
    const wallets = createWalletStore({ audit, clock });
    wallets.open('w1');
    wallets.deposit('w1', 1_000);
    wallets.withdraw('w1', 300);
    expect(audit.events()).toEqual([
      { sequence: 1, type: 'wallet.opened', subject: 'w1', at },
      { sequence: 2, type: 'wallet.deposited', subject: 'w1', at, amount: 1_000 },
      { sequence: 3, type: 'wallet.withdrawn', subject: 'w1', at, amount: 300 },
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
    wallets.withdraw('w1', 1.5);
    wallets.deposit('w1', 10);
    expect(audit.events().map((event) => [event.sequence, event.type])).toEqual([
      [1, 'wallet.opened'],
      [2, 'wallet.deposited'],
    ]);
  });

  it('works without an audit option', () => {
    const wallets = createWalletStore();
    expect(wallets.open('w1').ok).toBe(true);
  });
});

describe('ledger auditing', () => {
  it('records credits and debits against the entry account', () => {
    const audit = createAuditLog();
    const ledger = createLedger({ audit, clock });
    ledger.append({ account: 'a', direction: 'credit', amount: 700, description: 'in' });
    ledger.append({ account: 'b', direction: 'debit', amount: 200, description: 'out' });
    ledger.append({ account: 'a', direction: 'debit', amount: 0, description: 'invalid' });
    expect(audit.events()).toEqual([
      { sequence: 1, type: 'ledger.credited', subject: 'a', at, amount: 700 },
      { sequence: 2, type: 'ledger.debited', subject: 'b', at, amount: 200 },
    ]);
  });
});

describe('record store auditing', () => {
  const input = (reference: string, amount: number): RecordInput => ({
    context: 'invoice',
    category: 'services',
    amount,
    reference,
  });

  it('records each created record in input order', () => {
    const audit = createAuditLog();
    const records = createRecordStore({ audit, clock });
    records.createRecord(input('INV-1', 100));
    records.createRecords([input('INV-2', 200), input('INV-3', 300)]);
    expect(audit.events()).toEqual([
      { sequence: 1, type: 'record.created', subject: 'rec_1', at, amount: 100 },
      { sequence: 2, type: 'record.created', subject: 'rec_2', at, amount: 200 },
      { sequence: 3, type: 'record.created', subject: 'rec_3', at, amount: 300 },
    ]);
  });

  it('records nothing when a record or batch is rejected', () => {
    const audit = createAuditLog();
    const records = createRecordStore({ audit, clock });
    expect(() => records.createRecord(input('', 100))).toThrow();
    expect(() => records.createRecords([input('INV-1', 100), input('INV-2', 0)])).toThrow();
    expect(audit.events()).toEqual([]);
    records.createRecord(input('INV-3', 300));
    expect(audit.events().map((event) => event.sequence)).toEqual([1]);
  });
});

describe('payout service auditing', () => {
  const setup = () => {
    let now = new Date('2025-07-01T08:00:00Z');
    const tick: () => Date = () => now;
    const advance = (): void => {
      now = new Date(now.getTime() + 60_000);
    };
    const audit = createAuditLog();
    const wallets = createWalletStore({ audit, clock: tick });
    const ledger = createLedger({ audit, clock: tick });
    const payouts = createPayoutService({ wallets, ledger, clock: tick, audit });
    wallets.open('w1');
    wallets.deposit('w1', 10_000);
    return { audit, payouts, advance, start: audit.events().length };
  };

  const requested = (payouts: ReturnType<typeof setup>['payouts'], amount: number): string => {
    const result = payouts.request('w1', amount);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  };

  it('records a withdrawal then the request', () => {
    const { audit, payouts, start } = setup();
    const id = requested(payouts, 4_000);
    expect(audit.events().slice(start)).toEqual([
      { sequence: 3, type: 'wallet.withdrawn', subject: 'w1', at, amount: 4_000 },
      { sequence: 4, type: 'payout.requested', subject: id, at, amount: 4_000 },
    ]);
  });

  it('records each status change through to paid, with the debit first', () => {
    const { audit, payouts, advance } = setup();
    const id = requested(payouts, 4_000);
    advance();
    payouts.approve(id);
    advance();
    payouts.startProcessing(id);
    advance();
    payouts.markPaid(id);
    expect(types(audit).slice(-5)).toEqual([
      'payout.requested',
      'payout.approved',
      'payout.processing',
      'ledger.debited',
      'payout.paid',
    ]);
    const payout = payouts.get(id);
    const last = audit.events(id).at(-1);
    expect(last).toMatchObject({ type: 'payout.paid', amount: 4_000 });
    expect(last?.at).toEqual(payout?.updatedAt);
    expect(audit.events(id).map((event) => event.at.toISOString())).toEqual([
      '2025-07-01T08:00:00.000Z',
      '2025-07-01T08:01:00.000Z',
      '2025-07-01T08:02:00.000Z',
      '2025-07-01T08:03:00.000Z',
    ]);
  });

  it('records a deposit then the cancellation', () => {
    const { audit, payouts } = setup();
    const id = requested(payouts, 4_000);
    payouts.cancel(id);
    expect(audit.events().slice(-2)).toMatchObject([
      { type: 'wallet.deposited', subject: 'w1', amount: 4_000 },
      { type: 'payout.cancelled', subject: id, amount: 4_000 },
    ]);
  });

  it('records failure and retry', () => {
    const { audit, payouts } = setup();
    const id = requested(payouts, 4_000);
    payouts.approve(id);
    payouts.startProcessing(id);
    payouts.markFailed(id);
    payouts.retry(id);
    expect(audit.events(id).map((event) => event.type)).toEqual([
      'payout.requested',
      'payout.approved',
      'payout.processing',
      'payout.failed',
      'payout.retried',
    ]);
  });

  it('records nothing for rejected requests and moves, leaving no gaps', () => {
    const { audit, payouts, start } = setup();
    payouts.request('w1', 50);
    payouts.request('w1', 999_999);
    payouts.request('missing', 500);
    payouts.approve('po_404');
    expect(audit.events()).toHaveLength(start);
    const id = requested(payouts, 500);
    payouts.markPaid(id);
    payouts.approve(id);
    expect(audit.events().map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(types(audit).slice(start)).toEqual([
      'wallet.withdrawn',
      'payout.requested',
      'payout.approved',
    ]);
  });
});
