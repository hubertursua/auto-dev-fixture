import { describe, expect, it } from 'vitest';
import { defaultConfig, withOverrides } from '../src/config.js';

const otherDefaults = { defaultPageSize: 20, maxPageSize: 100, minPayoutAmount: 100 };

describe('payout fee setting', () => {
  it('is 0 by default and can be overridden without changing the other settings or the defaults', () => {
    expect(defaultConfig).toEqual({ ...otherDefaults, payoutFee: 0 });
    expect(withOverrides({ payoutFee: 250 })).toEqual({ ...otherDefaults, payoutFee: 250 });
    expect(defaultConfig).toEqual({ ...otherDefaults, payoutFee: 0 });
  });

  it('stays 0 when the overrides do not mention it', () => {
    expect(withOverrides({})).toHaveProperty('payoutFee', 0);
    expect(withOverrides({ minPayoutAmount: 1_000 })).toHaveProperty('payoutFee', 0);
  });
});
