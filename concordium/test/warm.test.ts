import { describe, expect, it, vi } from 'vitest';
import type { StoredVerdict } from '../src/service.js';
import { WarmKeeper } from '../src/warm.js';

const A = 'A'.repeat(43), B = 'B'.repeat(43);

function fakeService(stored: Record<string, number>) {
  const verdict = vi.fn(async (mint: string) => {
    if (mint === B && stored.failB) throw new Error('rpc 429');
    stored[mint] = 10_000;
    return { mint, verdict: 'RUGGED', riskScore: 88, stored: { at: 10_000 } } as unknown as StoredVerdict;
  });
  const lookup = (q: { mint: string }) => (stored[q.mint] != null ? ({ stored: { at: stored[q.mint] } } as unknown as StoredVerdict) : null);
  return { service: { lookup, verdict }, verdict };
}

describe('WarmKeeper', () => {
  it('judges only listed mints that are missing or stale, then leaves them alone', async () => {
    const stored: Record<string, number> = { [A]: 9_900 };          // A judged 100 s ago, B never
    const { service, verdict } = fakeService(stored);
    const warm = new WarmKeeper({ service, mints: [A, B], refreshS: 3600, now: () => 10_000 });
    expect(await warm.tick()).toEqual([B]);
    expect(verdict).toHaveBeenCalledTimes(1);
    expect(await warm.tick()).toEqual([]);                          // both fresh now: no model spend
  });

  it('re-judges once the verdict is older than the refresh period', async () => {
    const stored: Record<string, number> = { [A]: 0 };
    const { service } = fakeService(stored);
    expect(await new WarmKeeper({ service, mints: [A], refreshS: 3600, now: () => 10_000 }).tick()).toEqual([A]);
  });

  it('logs a failed run and carries on with the next mint', async () => {
    const stored: Record<string, number> = { failB: 1 };
    const { service } = fakeService(stored);
    const log = vi.fn();
    expect(await new WarmKeeper({ service, mints: [B, A], now: () => 10_000, log }).tick()).toEqual([A]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('failed: rpc 429'));
  });
});
