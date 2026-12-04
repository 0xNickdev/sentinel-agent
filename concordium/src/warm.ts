// Keeps a short, named list of tokens judged, so the example tokens on the site
// open instantly instead of running the swarm while a visitor waits. Off unless
// SENTINEL_WARM_MINTS lists mints: each costs one swarm run per cache period
// (SENTINEL_FREE_CACHE_HOURS, default 24 h), nothing else runs on a clock.
import type { StoredVerdict } from './service.js';

export interface WarmOptions {
  service: { lookup(q: { mint: string }): StoredVerdict | null; verdict(mint: string): Promise<StoredVerdict> };
  mints: string[];
  /** re-judge a mint once its newest verdict is this old; keep it under the free-door cache (default 23 h) */
  refreshS?: number;
  /** how often to look (default hourly) */
  checkMs?: number;
  now?: () => number;
  log?: (m: string) => void;
}

export class WarmKeeper {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly o: WarmOptions) {}

  /** Judge every listed mint whose newest verdict is missing or stale, one at a time. Returns the mints it ran. */
  async tick(): Promise<string[]> {
    if (this.busy) return [];
    this.busy = true;
    const ran: string[] = [];
    try {
      const now = this.o.now?.() ?? Math.floor(Date.now() / 1000);
      const refresh = this.o.refreshS ?? 23 * 3600;
      for (const mint of this.o.mints) {
        const prev = this.o.service.lookup({ mint });
        if (prev && now - prev.stored.at < refresh) continue;
        try {
          const v = await this.o.service.verdict(mint);
          ran.push(mint);
          this.o.log?.(`warm · ${mint.slice(0, 6)}… ${v.verdict} ${v.riskScore}`);
        } catch (e) {
          this.o.log?.(`warm · ${mint.slice(0, 6)}… failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      this.busy = false;
    }
    return ran;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => { void this.tick(); }, this.o.checkMs ?? 3600_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
