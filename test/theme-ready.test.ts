import { describe, expect, it } from 'vitest';
import { themeReady } from '../static/decision-map/src/theme-ready';

describe('themeReady', () => {
  it('waits for the colours', async () => {
    let checks = 0;
    await themeReady(() => ++checks === 3);
    expect(checks).toBe(3);
  });

  it('gives up at the limit, so the page always shows', async () => {
    const start = Date.now();
    await themeReady(() => false, 60);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
