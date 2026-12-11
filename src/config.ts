/** Library-wide settings. Every field has a default in {@link defaultConfig}. */
export interface Config {
  /** Page size used by list operations when the caller does not pass one. */
  readonly defaultPageSize: number;
  /** Largest page size a list operation accepts. */
  readonly maxPageSize: number;
  /** Smallest payout amount, in minor units, that can be requested. */
  readonly minPayoutAmount: number;
  /**
   * Hour of the day (0–23, UTC) from which a payout request counts as made on
   * the next business day. See "Settlement date" in the README.
   */
  readonly settlementCutoffHour: number;
  /** Dates (`YYYY-MM-DD`) that are not business days, besides weekends. */
  readonly holidays: readonly string[];
}

export const defaultConfig: Config = Object.freeze({
  defaultPageSize: 20,
  maxPageSize: 100,
  minPayoutAmount: 100,
  settlementCutoffHour: 15,
  holidays: Object.freeze([]),
});

/** Returns the defaults with `overrides` applied. Neither input is modified. */
export function withOverrides(overrides: Partial<Config> = {}): Config {
  return Object.freeze({ ...defaultConfig, ...overrides });
}
