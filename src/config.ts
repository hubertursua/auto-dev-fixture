/** Library-wide settings. Every field has a default in {@link defaultConfig}. */
export interface Config {
  /** Page size used by list operations when the caller does not pass one. */
  readonly defaultPageSize: number;
  /** Largest page size a list operation accepts. */
  readonly maxPageSize: number;
  /** Smallest payout amount, in minor units, that can be requested. */
  readonly minPayoutAmount: number;
  /**
   * ISO 4217 codes (such as `'USD'`) the library accepts. The first one is the
   * default currency, used wherever a caller does not name one. Never empty.
   */
  readonly currencies: readonly string[];
  /**
   * Per-currency minimum payout in minor units, such as `{ JPY: 1 }`. A
   * currency listed here uses its own minimum instead of `minPayoutAmount`.
   */
  readonly minPayoutAmounts?: Readonly<Record<string, number>>;
}

export const defaultConfig: Config = Object.freeze({
  defaultPageSize: 20,
  maxPageSize: 100,
  minPayoutAmount: 100,
  currencies: Object.freeze(['USD']),
});

/**
 * Returns the defaults with `overrides` applied. Neither input is modified.
 * Throws if `currencies` is empty or holds something that is not a
 * three-letter upper-case code.
 */
export function withOverrides(overrides: Partial<Config> = {}): Config {
  const merged = { ...defaultConfig, ...overrides };
  if (merged.currencies.length === 0) {
    throw new Error('currencies must list at least one currency');
  }
  for (const code of merged.currencies) {
    if (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code)) {
      throw new Error(`currency must be an ISO 4217 code such as 'USD', got ${String(code)}`);
    }
  }
  return Object.freeze({
    ...merged,
    currencies: Object.freeze([...merged.currencies]),
    ...(merged.minPayoutAmounts === undefined
      ? {}
      : { minPayoutAmounts: Object.freeze({ ...merged.minPayoutAmounts }) }),
  });
}
