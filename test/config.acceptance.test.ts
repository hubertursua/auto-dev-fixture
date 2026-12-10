import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/index.js';

describe('minimum deposit setting', () => {
  it('defaults the minimum deposit to 1 minor unit and keeps the other defaults', () => {
    expect(defaultConfig).toEqual({
      defaultPageSize: 20,
      maxPageSize: 100,
      minPayoutAmount: 100,
      minDepositAmount: 1,
    });
  });
});
