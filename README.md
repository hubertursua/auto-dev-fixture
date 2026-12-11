# payments-core

A small, in-memory TypeScript library for payment primitives: payment records,
wallets, an append-only ledger and payouts. It has no runtime dependencies and
does no I/O; callers own persistence and transport.

## Domain

- **Amounts** are integers in minor units (cents, pence, …). Anything else is
  rejected with `INVALID_AMOUNT`.
- **Errors** are values, not exceptions. Operations return
  `Result<T, E>` (`{ ok: true, value }` or `{ ok: false, error }`), where each
  error has a `code` and a `message`. See `src/errors.ts`.
- **Records** are created in a context: `invoice`, `refund` or `adjustment`.
  Each context has its own set of allowed categories
  (`ALLOWED_CATEGORIES`, `listAllowedCategories(context)`).
  `createRecords` creates a batch all-or-nothing.
- **Wallets** hold an available balance. `withdraw` returns
  `INSUFFICIENT_FUNDS` rather than going negative.
- **Ledger** entries are append-only credits and debits; balances are derived
  from the entries.
- **Payouts** move money out of a wallet. Requesting one reserves the amount;
  cancelling returns it; paying records a debit in the ledger.

  | Status       | Can move to                    |
  | ------------ | ------------------------------ |
  | `pending`    | `approved`, `cancelled`        |
  | `approved`   | `processing`, `cancelled`      |
  | `processing` | `paid`, `failed`               |
  | `failed`     | `pending` (retry), `cancelled` |
  | `paid`       | —                              |
  | `cancelled`  | —                              |

  `paid` and `cancelled` are terminal: once a payout reaches either, its status
  never changes again. Disallowed moves return `INVALID_TRANSITION`.

- **Expiry windows** (`validateExpiry`) take an `issuedAt` and an `expiresAt`
  (a `Date` or an ISO 8601 string); `expiresAt` must be after `issuedAt`.
- **Configuration** lives in `src/config.ts`: `defaultConfig` plus
  `withOverrides(partial)`. Stores and services accept a `config` option.

## Audit trail

`createAuditLog()` returns an `AuditLog` that records money movements and
status changes. Pass it as the `audit` option to the stores that should
record into it:

```ts
const audit = createAuditLog();
const wallets = createWalletStore({ audit, clock });
const ledger = createLedger({ audit, clock });
const records = createRecordStore({ audit, clock });
const payouts = createPayoutService({ wallets, ledger, clock, audit });

audit.events(); // every event, oldest first
audit.events('w1'); // only events about wallet w1
```

Each `AuditEvent` is `{ sequence, type, subject, at, amount? }`. `sequence`
counts from 1 with no gaps; `at` comes from the recording store's clock (for
payouts, it is the payout's `updatedAt`). `events()` returns a new array on
each call.

| Source  | Events                                                                                                                                              | Subject   | Amount |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------ |
| Wallets | `wallet.opened`, `wallet.deposited`, `wallet.withdrawn`                                                                                             | wallet id | moved¹ |
| Ledger  | `ledger.credited`, `ledger.debited`                                                                                                                 | account   | entry  |
| Records | `record.created`                                                                                                                                    | record id | record |
| Payouts | `payout.requested`, `payout.approved`, `payout.processing`, `payout.paid`, `payout.failed`, `payout.retried` (failed → pending), `payout.cancelled` | payout id | payout |

¹ `wallet.opened` has no amount.

Only changes that happen are recorded: a call that fails records nothing, and
`createRecords` records one `record.created` per record, in input order, only
when the whole batch is created. When the payout service and its wallet store
and ledger share a log, side effects come first: `wallet.withdrawn` before
`payout.requested`, `wallet.deposited` before `payout.cancelled`, and
`ledger.debited` before `payout.paid`. Without an `audit` option nothing is
recorded.

Time and ids are injected (`clock` option, sequential ids), so behaviour is
deterministic in tests.

## Development

Requires Node.js 24 (see `.nvmrc`).

```sh
npm ci                # install
npm test              # run the test suite (vitest)
npm run lint          # eslint, zero warnings allowed
npm run typecheck     # tsc --noEmit
npm run format:check  # prettier --check
npm run format        # prettier --write
```

CI runs `lint`, `typecheck`, `format:check` and `test` on every pull request
and on pushes to `main` and `staging`.
