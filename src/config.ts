/** Library-wide settings. Every field has a default in {@link defaultConfig}. */
export interface Config {
  /** Page size used by list operations when the caller does not pass one. */
  readonly defaultPageSize: number;
  /** Largest page size a list operation accepts. */
  readonly maxPageSize: number;
  /** Smallest payout amount, in minor units, that can be requested. */
  readonly minPayoutAmount: number;
  /** Flat fee, in minor units, charged on every payout on top of its amount. A non-negative integer. */
  readonly payoutFee: number;
}

export const defaultConfig: Config = Object.freeze({
  defaultPageSize: 20,
  maxPageSize: 100,
  minPayoutAmount: 100,
  payoutFee: 0,
});

/**
 * Returns the defaults with `overrides` applied. Neither input is modified.
 *
 * Throws a `RangeError` if `payoutFee` is not a non-negative safe integer.
 */
export function withOverrides(overrides: Partial<Config> = {}): Config {
  const config: Config = Object.freeze({ ...defaultConfig, ...overrides });
  if (!Number.isSafeInteger(config.payoutFee) || config.payoutFee < 0) {
    throw new RangeError(
      `payoutFee must be a non-negative integer number of minor units, got ${String(config.payoutFee)}`,
    );
  }
  return config;
}
