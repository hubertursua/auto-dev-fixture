import { describe, expect, it } from 'vitest';
import { defaultConfig, withOverrides } from '../src/config.js';

describe('payout maximum setting', () => {
  it('defaults to 1,000,000 and can be overridden without changing the defaults', () => {
    expect(defaultConfig).toMatchObject({
      defaultPageSize: 20,
      maxPageSize: 100,
      minPayoutAmount: 100,
      maxPayoutAmount: 1_000_000,
    });

    const config = withOverrides({ maxPayoutAmount: 50_000 });

    expect(config.maxPayoutAmount).toBe(50_000);
    expect(defaultConfig.maxPayoutAmount).toBe(1_000_000);
  });

  it('keeps the default payout maximum when only another setting is overridden', () => {
    expect(withOverrides({ defaultPageSize: 5 }).maxPayoutAmount).toBe(1_000_000);
  });
});
