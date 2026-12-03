"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ago, short } from "@/lib/api";

export interface LedgerCall { digest: string; mint: string; verdict: string; at: number; p: number; outcome: "rugged" | "alive" | "pending" | "void" }

const H = 220;
const STEP = 6;
const BAR = 3.2;
const FILL: Record<LedgerCall["outcome"], string> = { rugged: "var(--red)", alive: "hsl(119 60% 34%)", pending: "transparent", void: "var(--line-2)" };
const WORD: Record<LedgerCall["outcome"], string> = { rugged: "rugged within 24 h", alive: "alive at 24 h", pending: "sealed, not graded yet", void: "nothing at stake, not scored" };

/** One mark per sealed call: height = sealed P(rug), colour = what happened. Hover reads a call; click opens its record. */
export function HeroLedger({ calls }: { calls: LedgerCall[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const router = useRouter();
  const w = calls.length * STEP;
  const c = hover == null ? null : calls[hover]!;
  return (
    <div className="relative">
      <div className="flex items-end justify-between mono text-[10px] text-fg-4 mb-2">
        <span>P(rug), sealed before the outcome</span>
        <span className="hidden sm:inline">oldest → newest</span>
      </div>
      <svg viewBox={`0 0 ${w} ${H}`} preserveAspectRatio="none" className="block w-full h-[clamp(120px,20vh,200px)] cursor-crosshair" role="img"
        aria-label={`${calls.length} sealed calls: bar height is the sealed probability of a rug, red bars rugged, green bars survived`}
        onMouseLeave={() => setHover(null)}>
        <line x1="0" x2={w} y1={H / 2} y2={H / 2} stroke="var(--line-2)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
        <line x1="0" x2={w} y1={H - 0.5} y2={H - 0.5} stroke="var(--line-2)" vectorEffect="non-scaling-stroke" />
        {calls.map((k, i) => {
          const h = Math.max(3, k.p * H);
          const dim = hover != null && hover !== i;
          return (
            <g key={k.digest} onMouseEnter={() => setHover(i)} onClick={() => router.push(`/audit/${k.digest}`)}>
              {/* a full-height hit area, so thin bars are easy to point at */}
              <rect x={i * STEP} y={0} width={STEP} height={H} fill="transparent" />
              <rect x={i * STEP + (STEP - BAR) / 2} y={H - h} width={BAR} height={h} fill={FILL[k.outcome]}
                stroke={k.outcome === "pending" ? "var(--fg-3)" : "none"} strokeWidth={k.outcome === "pending" ? 1 : 0} vectorEffect="non-scaling-stroke"
                className="ledger-bar" style={{ animationDelay: `${0.7 + i * 0.004}s`, opacity: dim ? 0.35 : 1 }} />
            </g>
          );
        })}
      </svg>
      <div className="h-6 mt-2 mono text-[11px] text-fg-3" aria-live="polite">
        {c ? (
          <span>
            <span className="text-fg">{short(c.mint, 4)}</span> · {c.verdict} · sealed P <span className="text-fg">{c.p.toFixed(2)}</span> ·{" "}
            <span style={{ color: c.outcome === "rugged" ? "var(--red)" : c.outcome === "alive" ? "var(--accent)" : undefined }}>{WORD[c.outcome]}</span> · {ago(c.at)} · open the record
          </span>
        ) : <span className="text-fg-4">point at a call to read it</span>}
      </div>
    </div>
  );
}
