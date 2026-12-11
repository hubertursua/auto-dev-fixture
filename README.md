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
status changes. Pass it as the `audit` option to any store or service:

```ts
const audit = createAuditLog();
const wallets = createWalletStore({ audit, clock });
const ledger = createLedger({ audit, clock });
const records = createRecordStore({ audit, clock });
const payouts = createPayoutService({ wallets, ledger, clock, audit });
```

`audit.events()` returns every event so far, oldest first;
`audit.events(subject)` returns only the events about one wallet id, ledger
account, payout id or record id. Each call returns a new array. An
`AuditEvent` is `{ sequence, type, subject, at, amount? }`, where `sequence`
counts from 1 in recording order and `at` comes from the clock of the store
that recorded it.

| Source  | Events (`amount` set unless noted)                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Wallets | `wallet.opened` (no amount), `wallet.deposited`, `wallet.withdrawn`                                                            |
| Ledger  | `ledger.credited` / `ledger.debited` per entry; subject is the entry's account                                                 |
| Records | `record.created`, subject is the record id                                                                                     |
| Payouts | `payout.requested`, then one per status change: `payout.approved`, `.processing`, `.paid`, `.failed`, `.cancelled`, `.retried` |

Payout events carry the payout's amount, and their `at` is the payout's
`updatedAt`. A retry (failed back to pending) is `payout.retried`.

Only changes that happened are recorded: a call that fails records nothing,
so sequences have no gaps. `createRecords` records one `record.created` per
record, in input order, only once the whole batch is created. When the payout
service and its stores share a log, events appear in the order the changes
happen: a request records `wallet.withdrawn` then `payout.requested`; a
cancellation `wallet.deposited` then `payout.cancelled`; paying
`ledger.debited` then `payout.paid`. Without the `audit` option nothing is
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
