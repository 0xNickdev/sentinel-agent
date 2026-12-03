"use client";
import Link from "next/link";
import { useRef } from "react";
import { useInView } from "motion/react";

const BARS: { label: string; value: string; frac: number; ghost?: number; empty?: boolean }[] = [
  { label: "Mainnet agents", value: "5,697", frac: 1 },
  { label: "Testnet agents", value: "1,696", frac: 1696 / 5697 },
  { label: "Valid badges checked (mainnet)", value: "396 / 2,056", frac: 396 / 5697, ghost: 2056 / 5697 },
  { label: "Graded records", value: "0", frac: 0, empty: true },
];

const STATS = [
  { k: "115", v: "owners on mainnet" },
  { k: "87%", v: "of agents on five hosts" },
  { k: "#1", v: "graded agent: Sentinel's own rug swarm" },
];

export function Measured() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "0px 0px -15% 0px" });
  const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";
  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-8 py-20 md:py-28" aria-labelledby="ts-measured">
      <h2 id="ts-measured" className="sr-only">Agents with a graded track record before Sentinel: zero</h2>
      <div ref={ref} className="grid lg:grid-cols-[5fr_6fr] gap-12 lg:gap-[6%] items-center">
        <div>
          <div className="mono text-[11px] sm:text-xs uppercase tracking-[0.14em] text-fg-3">Measured · 3 December 2026</div>
          <div aria-hidden="true" className="display-num text-[clamp(140px,20vw,320px)] leading-[0.9] mt-4 text-fg">0</div>
          <div className="mono text-[11px] sm:text-xs uppercase tracking-[0.14em] text-fg-4 mt-4 max-w-[34ch]">Agents with a graded track record · before Sentinel</div>
        </div>
        <div>
          <ul className="list-none p-0 m-0 space-y-6">
            {BARS.map((b, i) => (
              <li key={b.label}>
                <div className="flex items-baseline justify-between gap-4 mb-2">
                  <span className="text-sm text-fg-2">{b.label}</span>
                  <span className={`mono text-sm tabular-nums ${b.empty ? "text-accent" : "text-fg"}`}>{b.value}</span>
                </div>
                <div className={`relative h-3 rounded-sm bg-bg-2 overflow-hidden ${b.empty ? "outline outline-1 outline-[var(--accent)]" : ""}`}>
                  {b.ghost && <div className="absolute inset-y-0 left-0 bg-line-2" style={{ width: `${b.ghost * 100}%` }} />}
                  {!b.empty && (
                    <div className="absolute inset-y-0 left-0 w-full bg-accent origin-left transition-transform duration-[1400ms] ease-[var(--ease-out-expo)] motion-reduce:transition-none"
                      style={{ transform: `scaleX(${seen ? b.frac : 0})`, transitionDelay: `${i * 110}ms`, width: "100%" }} />
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="mono text-[11px] text-fg-4 mt-6">Endpoint and card checks in the full audit: github.com/0xNickdev/sentinel-agent, concordium/cards/registry-audit-mainnet.json</p>
        </div>
      </div>

      <div className="mt-16 md:mt-20 grid sm:grid-cols-3 border-t border-line">
        {STATS.map((s, i) => (
          <div key={s.k} className={`py-8 sm:px-8 ${i === 0 ? "sm:pl-0" : "sm:border-l sm:border-line"} ${i > 0 ? "border-t sm:border-t-0 border-line" : ""}`}>
            <div className="display-num text-[clamp(32px,3.6vw,52px)] leading-none text-fg">{s.k}</div>
            <div className="text-sm text-fg-3 mt-3 max-w-[28ch]">{s.v}</div>
          </div>
        ))}
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link href="/trust" className={`pill pill-accent ${focus}`}>Ask before you pay <span aria-hidden="true">→</span></Link>
        <Link href="/trust#audit" className={`pill pill-ghost ${focus}`}>Read the audit</Link>
      </div>
    </section>
  );
}
