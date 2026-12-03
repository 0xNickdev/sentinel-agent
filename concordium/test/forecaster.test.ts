import { describe, expect, it } from 'vitest';
import { minuteVolatility, normCdf, pickThreshold, probabilityAbove } from '../src/forecaster.js';

describe('normCdf', () => {
  it('matches known values', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normCdf(-1)).toBeCloseTo(0.1587, 3);
  });
});

describe('minuteVolatility', () => {
  it('needs enough data and is zero for a flat line', () => {
    expect(minuteVolatility([1, 2, 3])).toBeNull();
    expect(minuteVolatility(Array(30).fill(100))).toBe(0);
  });
  it('grows with the swings', () => {
    const calm = Array.from({ length: 30 }, (_, i) => 100 + (i % 2) * 0.1);
    const wild = Array.from({ length: 30 }, (_, i) => 100 + (i % 2) * 2);
    expect(minuteVolatility(wild)!).toBeGreaterThan(minuteVolatility(calm)!);
  });
});

describe('probabilityAbove', () => {
  it('is one half at the money and monotone in the threshold', () => {
    expect(probabilityAbove(100, 100, 0.001, 30)).toBeCloseTo(0.5, 4);
    expect(probabilityAbove(100, 99.8, 0.001, 30)).toBeGreaterThan(0.5);
    expect(probabilityAbove(100, 100.2, 0.001, 30)).toBeLessThan(0.5);
  });
  it('never says 0 or 1', () => {
    expect(probabilityAbove(100, 200, 0.001, 30)).toBe(0.02);
    expect(probabilityAbove(100, 50, 0.001, 30)).toBe(0.98);
    expect(probabilityAbove(100, 101, 0, 30)).toBe(0.02);
  });
});

describe('pickThreshold', () => {
  it('cycles around the price, in cents', () => {
    expect([0, 1, 2, 3, 4, 5].map(r => pickThreshold(50_000, r))).toEqual([49_925, 49_975, 50_000, 50_025, 50_075, 49_925]);
  });
});
