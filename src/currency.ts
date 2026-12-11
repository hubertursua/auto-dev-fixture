import type { Config } from './config.js';
import { err, ok, type Result, type UnsupportedCurrencyError } from './errors.js';

/** The first entry of `config.currencies`. */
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
 * Resolves the currency a caller asked for: the default currency when
 * `currency` is undefined, otherwise `currency` if the config supports it.
 */
export function resolveCurrency(
  config: Config,
  currency: string | undefined,
): Result<string, UnsupportedCurrencyError> {
  if (currency === undefined) {
    return ok(defaultCurrency(config));
  }
  if (!isSupportedCurrency(config, currency)) {
    return err({
      code: 'UNSUPPORTED_CURRENCY',
      message: `currency ${String(currency)} is not supported`,
      currency,
    });
  }
  return ok(currency);
}

/** The minimum payout for `currency`: its `minPayoutAmounts` entry, else `minPayoutAmount`. */
export function minPayoutAmountFor(config: Config, currency: string): number {
  const perCurrency = config.minPayoutAmounts;
  if (perCurrency !== undefined && Object.hasOwn(perCurrency, currency)) {
    const minimum = perCurrency[currency];
    if (minimum !== undefined) {
      return minimum;
    }
  }
  return config.minPayoutAmount;
}
