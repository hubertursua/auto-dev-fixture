# payments-core

A small, in-memory TypeScript library for payment primitives: payment records,
wallets, an append-only ledger and payouts. It has no runtime dependencies and
does no I/O; callers own persistence and transport.

## Domain

- **Amounts** are integers in minor units (cents, pence, …). Anything else is
  rejected with `INVALID_AMOUNT`.
- **Currencies** are ISO 4217 code strings such as `'USD'`. Every wallet,
  payout, ledger entry and payment record has a `currency`. The codes the
  library accepts are `config.currencies` (default `['USD']`); the first one is
  the default currency, used wherever a caller does not name one. A code not in
  the list is rejected with `UNSUPPORTED_CURRENCY` (which carries `currency`),
  or, for records, a thrown error. Amounts in different currencies are never
  converted or combined:
  - `wallets.open(walletId, currency?)` fixes the wallet's currency.
  - A payout is in its wallet's currency, and paying it posts its ledger debit
    in that currency. The minimum payout is `config.minPayoutAmounts[currency]`
    when set (for example `{ JPY: 1 }`), otherwise `config.minPayoutAmount`.
  - `ledger.append({ ..., currency? })` posts in the given currency;
    `ledger.balance(account, currency?)` counts only that currency (default:
    the default currency). `balanceOf(entries, account, currency?)` counts only
    the given currency, or every entry when none is given; `balancesByAccount`
    and `netTotal` do not separate currencies.
  - `createRecord({ ..., currency? })` stores the record in that currency;
    `list(context, { currency })` lists only that currency, with paging and
    `total` applied after the filter.

  Give the wallet store, ledger and payout service the same `config`, so a
  wallet's currency is one the ledger accepts.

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
  `withOverrides(partial)`. Stores, the ledger and services accept a `config`
  option. Settings: `defaultPageSize`, `maxPageSize`, `minPayoutAmount`,
  `currencies` (must not be empty) and the optional `minPayoutAmounts`.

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
