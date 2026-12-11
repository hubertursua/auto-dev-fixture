import type { Config } from './config.js';
import { err, ok, type Result, type UnsupportedCurrencyError } from './errors.js';

/** The currency used when a caller does not name one: the first in `config.currencies`. */
export function defaultCurrency(config: Config): string {
  const [first] = config.currencies;
  if (first === undefined) {
    throw new Error('config.currencies must list at least one currency');
  }
  return first;
}

export function isSupportedCurrency(config: Config, currency: string): boolean {
  return config.currencies.includes(currency);
}

/**
 * Resolves the currency to use: `currency` if given, otherwise the default.
 * Fails with `UNSUPPORTED_CURRENCY` if it is not in `config.currencies`.
 */
export function resolveCurrency(
  config: Config,
  currency?: string,
): Result<string, UnsupportedCurrencyError> {
  const resolved = currency ?? defaultCurrency(config);
  if (!isSupportedCurrency(config, resolved)) {
    return err({
      code: 'UNSUPPORTED_CURRENCY',
      message: `currency ${String(resolved)} is not supported`,
      currency: resolved,
    });
  }
  return ok(resolved);
}

/** Smallest payout in `currency`: its entry in `minPayoutAmounts`, else `minPayoutAmount`. */
export function minPayoutAmountFor(config: Config, currency: string): number {
  return config.minPayoutAmounts?.[currency] ?? config.minPayoutAmount;
}
