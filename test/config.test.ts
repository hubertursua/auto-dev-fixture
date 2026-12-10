import { describe, expect, it } from 'vitest';
import { defaultConfig, withOverrides } from '../src/config.js';

describe('config', () => {
  it('has defaults for every setting', () => {
    expect(defaultConfig).toEqual({
      defaultPageSize: 20,
      maxPageSize: 100,
      minPayoutAmount: 100,
      maxPayoutAmount: 1_000_000,
    });
  });

  it('applies overrides on top of the defaults', () => {
    const config = withOverrides({ defaultPageSize: 5 });
    expect(config.defaultPageSize).toBe(5);
    expect(config.maxPageSize).toBe(defaultConfig.maxPageSize);
  });

  it('overrides the maximum payout amount', () => {
    const config = withOverrides({ maxPayoutAmount: 50_000 });
    expect(config.maxPayoutAmount).toBe(50_000);
    expect(config.minPayoutAmount).toBe(defaultConfig.minPayoutAmount);
    expect(defaultConfig.maxPayoutAmount).toBe(1_000_000);
  });

  it('leaves the defaults untouched', () => {
    withOverrides({ maxPageSize: 1 });
    expect(defaultConfig.maxPageSize).toBe(100);
    expect(Object.isFrozen(defaultConfig)).toBe(true);
  });
});
