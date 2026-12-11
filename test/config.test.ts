import { describe, expect, it } from 'vitest';
import { defaultConfig, withOverrides } from '../src/config.js';

describe('config', () => {
  it('has defaults for every setting', () => {
    expect(defaultConfig).toEqual({
      defaultPageSize: 20,
      maxPageSize: 100,
      minPayoutAmount: 100,
      currencies: ['USD'],
    });
  });

  it('applies overrides on top of the defaults', () => {
    const config = withOverrides({ defaultPageSize: 5 });
    expect(config.defaultPageSize).toBe(5);
    expect(config.maxPageSize).toBe(defaultConfig.maxPageSize);
  });

  it('leaves the defaults untouched', () => {
    withOverrides({ maxPageSize: 1 });
    expect(defaultConfig.maxPageSize).toBe(100);
    expect(Object.isFrozen(defaultConfig)).toBe(true);
  });

  it('accepts currencies and per-currency minimums', () => {
    const config = withOverrides({ currencies: ['EUR', 'JPY'], minPayoutAmounts: { JPY: 1 } });
    expect(config.currencies).toEqual(['EUR', 'JPY']);
    expect(config.minPayoutAmounts).toEqual({ JPY: 1 });
    expect(Object.isFrozen(config.currencies)).toBe(true);
  });

  it('rejects an empty currency list', () => {
    expect(() => withOverrides({ currencies: [] })).toThrow('at least one currency');
  });
});
