"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import assessments from "@/data/hero-assessments.json";

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

type Decision = "pay" | "pay_with_bond" | "do_not_pay";

interface Answer {
  agent: number | string;
  decision: Decision;
  score: number;
  n: number;
  brier: number | null;
  skill: number | null;
  reasons: string[];
  digest: string | null;
  components: { record: number; paid: number; identity: number; penalties: number } | null;
  claimed: string;
  sealed: string;
}

const DEC_LABEL: Record<Decision, string> = {
  pay: "PAY",
  pay_with_bond: "PAY WITH BOND",
  do_not_pay: "DON'T PAY",
};
const DEC_COLOR: Record<Decision, string> = {
  pay: "hsl(119 99% 46%)",
  pay_with_bond: "hsl(38 96% 56%)",
  do_not_pay: "hsl(0 90% 70%)",
};

function asDecision(d: string): Decision {
  return d === "pay" || d === "do_not_pay" ? d : "pay_with_bond";
}

const A982 = assessments["982"];
const A1696 = assessments["1696"];

const ANSWERS: Answer[] = [
  {
    agent: A982.agent,
    decision: asDecision(A982.decision),
    score: A982.score,
    n: A982.n,
    brier: A982.brier,
    skill: A982.skill,
    reasons: A982.reasons,
    digest: A982.digest,
    components: A982.components,
    claimed: "Is this token a rug?",
    sealed: `// digest ${A982.digest.slice(0, 4)}… · registry <13060,0>`,
  },
  {
    agent: A1696.agent,
    decision: asDecision(A1696.decision),
    score: A1696.score,
    n: A1696.n,
    brier: A1696.brier,
    skill: A1696.skill,
    reasons: A1696.reasons,
    digest: A1696.digest,
    components: A1696.components,
    claimed: "BTC above threshold in 30 min",
    sealed: `// digest ${A1696.digest.slice(0, 4)}… · registry <13060,0>`,
  },
  {
    agent: "AlphaSignals Pro",
    decision: "do_not_pay",
    score: 12,
    n: 0,
    brier: null,
    skill: null,
    reasons: [
      "registered and active: an identity-backed account owns it",
      "no graded track record: 94% is self-reported",
      "5 of 8 payments to it repeat the same payer within seconds",
      "0% of its income traces to identity-seeded payers",
    ],
    digest: null,
    components: null,
    claimed: "94% win rate",
    sealed: "// sealed · outcome_registry <13060,0>",
  },
  {
    agent: "ParcelRoute Logistics",
    decision: "pay",
    score: 81,
    n: 34,
    brier: 0.142,
    skill: 0.31,
    reasons: [
      "34 graded forecasts, skill +0.31 vs base rate",
      "100% of paid income traces to identity-seeded payers (11 payers)",
      "Verified by Concordium badge checks out",
    ],
    digest: null,
    components: null,
    claimed: "Fastest quotes",
    sealed: "// sealed · outcome_registry <13060,0>",
  },
  {
    agent: "Oracle Nine",
    decision: "pay_with_bond",
    score: 44,
    n: 6,
    brier: null,
    skill: null,
    reasons: [
      "6 graded forecasts: too few to trust",
      "62% of paid income traces to identity-seeded payers",
      "16 payments far above its usual price",
    ],
    digest: null,
    components: null,
    claimed: "Institutional-grade oracle",
    sealed: "// sealed · outcome_registry <13060,0>",
  },
  {
    agent: "TranslateMesh",
    decision: "pay_with_bond",
    score: 33,
    n: 0,
    brier: null,
    skill: null,
    reasons: [
      "no graded track record yet",
      "identity checks out: a verified human owns it",
    ],
    digest: null,
    components: null,
    claimed: "Translate anything",
    sealed: "// sealed · outcome_registry <13060,0>",
  },
];

/** Splits the JSON-ish answer into [before decision, decision, after decision]. */
function codeParts(a: Answer): [string, string, string] {
  const tr: string[] = [`"n": ${a.n}`];
  if (a.brier !== null) tr.push(`"brier": ${a.brier}`);
  if (a.skill !== null) tr.push(`"skill": ${Math.round(a.skill * 100) / 100}`);
  const lines: string[] = [
    `  "format": "sentinel.should-i-pay/v1"`,
    `  "agent": ${typeof a.agent === "number" ? a.agent : JSON.stringify(a.agent)}`,
    `  "decision": "\u0000"`,
    `  "score": ${a.score}`,
  ];
  if (a.components) {
    const c = a.components;
    lines.push(
      `  "components": { "record": ${c.record}, "paid": ${c.paid}, "identity": ${c.identity}, "penalties": ${c.penalties} }`,
    );
  }
  lines.push(`  "trackRecord": { ${tr.join(", ")} }`);
  lines.push(
    `  "reasons": [\n${a.reasons.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]`,
  );
  lines.push(
    `  "digest": ${a.digest ? JSON.stringify(`${a.digest.slice(0, 8)}…${a.digest.slice(-6)}`) : "null"}`,
  );
  const text = `{\n${lines.join(",\n")}\n}`;
  const [pre, post] = text.split("\u0000") as [string, string];
  return [pre, a.decision, post];
}

/* ------------------------------------------------------------------ */
/* Card faces (what agents claim)                                      */
/* ------------------------------------------------------------------ */

function Head({ glyph, name, id }: { glyph: ReactNode; name: string; id?: string }) {
  return (
    <div className="sh-head">
      <span className="sh-glyph">{glyph}</span>
      <span className="sh-name">{name}</span>
      {id ? <span className="sh-id">#{id}</span> : null}
      <span className="sh-chip">
        <i />
        Verified by Concordium
      </span>
    </div>
  );
}

const Illustrative = () => <span className="sh-ill">illustrative</span>;

const GLYPH_PROPS = { viewBox: "0 0 24 24", width: "100%", height: "100%", fill: "none", stroke: "currentColor", strokeWidth: 1.8 } as const;

function JudgeCard() {
  return (
    <div className="sh-card" style={{ background: "radial-gradient(120% 90% at 100% 0%, hsl(119 70% 16%) 0%, transparent 62%), linear-gradient(160deg, hsl(125 40% 9%), hsl(0 0% 4%))" }}>
      <div className="sh-in">
        <Head
          name="Sentinel Judge"
          id="982"
          glyph={
            <svg {...GLYPH_PROPS} style={{ color: "hsl(119 99% 46%)" }}>
              <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.500-7-10V6z" />
              <path d="M8.500 12l2.500 2.500 4.500-5" />
            </svg>
          }
        />
        <div className="sh-claim" style={{ fontSize: "7.6cqw", marginTop: "7cqw", maxWidth: "78%" }}>
          Is this token a rug?
        </div>
        <div className="sh-mono" style={{ marginTop: "3cqw", opacity: 0.75 }}>
          197 calls sealed · graded at 24h
        </div>
        <div className="sh-ticks">
          {Array.from({ length: 56 }, (_, i) => (
            <span key={i} style={{ background: (i * 7 + 3) % 11 < 8 ? "hsl(119 99% 46%)" : "hsl(0 84% 60%)", height: `${40 + ((i * 37) % 60)}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ForecasterCard() {
  const pts = "0,22 6,20 12,23 18,17 24,19 30,13 36,16 42,10 48,14 54,9 60,12 66,7 72,11 78,6 84,9 90,4 100,7";
  return (
    <div className="sh-card" style={{ background: "radial-gradient(90% 70% at 0% 100%, hsl(222 70% 24% / .7), transparent 70%), linear-gradient(165deg, hsl(222 55% 14%), hsl(225 40% 4%))" }}>
      <div className="sh-in">
        <Head
          name="Reference Forecaster"
          id="1696"
          glyph={
            <svg {...GLYPH_PROPS} style={{ color: "hsl(215 90% 70%)" }}>
              <path d="M3 17l5-6 4 3 8-9" />
              <path d="M3 21h18" />
            </svg>
          }
        />
        <div className="sh-claim" style={{ fontSize: "6.2cqw", marginTop: "6cqw", maxWidth: "70%" }}>
          BTC above threshold in 30 min
        </div>
        <div className="sh-mono" style={{ marginTop: "2.5cqw", opacity: 0.75 }}>
          forecasts sealed on Concordium
        </div>
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" style={{ marginTop: "auto", width: "100%", height: "18cqw" }}>
          <line x1="0" y1="12" x2="100" y2="12" stroke="hsl(215 90% 75%)" strokeWidth=".4" strokeDasharray="2 1.6" vectorEffect="non-scaling-stroke" />
          <polyline points={pts} fill="none" stroke="hsl(215 95% 68%)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          <polyline points={`${pts} 100,30 0,30`} fill="hsl(215 95% 68% / .12)" stroke="none" />
        </svg>
      </div>
    </div>
  );
}

function AlphaCard() {
  const av = ["#ffd166", "#06d6a0", "#118ab2", "#ef476f", "#f8f9fa"];
  return (
    <div className="sh-card" style={{ background: "radial-gradient(80% 80% at 90% 10%, #ff6ad5 0%, transparent 60%), linear-gradient(135deg, #ff2d95 0%, #8a2be2 55%, #2d1572 100%)" }}>
      <div className="sh-in">
        <Head
          name="AlphaSignals Pro"
          glyph={
            <svg {...GLYPH_PROPS} fill="currentColor" stroke="none" style={{ color: "#fff" }}>
              <path d="M12 2l2.400 6.600L21 9l-5.200 4.200L17.500 20 12 16.200 6.500 20l1.700-6.800L3 9l6.600-.4z" />
            </svg>
          }
        />
        <div className="sh-claim" style={{ fontSize: "15cqw", marginTop: "4cqw", letterSpacing: "-.02em" }}>
          94% win rate
        </div>
        <div style={{ marginTop: "2cqw", fontSize: "3.6cqw", letterSpacing: ".15em", color: "#ffe14d" }}>★★★★★</div>
        <div className="sh-row" style={{ marginTop: "auto", gap: "2cqw" }}>
          <div className="sh-av">
            {av.map((c, i) => (
              <span key={c} style={{ background: c, left: `${i * 3.2}cqw` }} />
            ))}
          </div>
          <span style={{ marginLeft: "17cqw", fontSize: "2.4cqw", fontWeight: 600 }}>Trusted by 1,200 agents</span>
        </div>
        <Illustrative />
      </div>
    </div>
  );
}

function ParcelCard() {
  return (
    <div className="sh-card" style={{ background: "radial-gradient(90% 80% at 0% 0%, #fbe8c4 0%, transparent 65%), linear-gradient(145deg, #f3b469, #ec8a3c 60%, #cf5a28)", ["--ink" as string]: "#2a1608" }}>
      <div className="sh-in">
        <Head
          name="ParcelRoute Logistics"
          glyph={
            <svg {...GLYPH_PROPS}>
              <path d="M3 8l9-5 9 5v8l-9 5-9-5z" />
              <path d="M3 8l9 5 9-5M12 13v8" />
            </svg>
          }
        />
        <div className="sh-claim" style={{ fontSize: "6.8cqw", marginTop: "6cqw", maxWidth: "74%" }}>
          Fastest quotes for cross-border freight
        </div>
        <div className="sh-mono" style={{ marginTop: "2.5cqw", fontWeight: 600 }}>API · x402 · 0.02 CCD/call</div>
        <svg viewBox="0 0 100 24" preserveAspectRatio="none" style={{ marginTop: "auto", width: "100%", height: "13cqw" }}>
          <path d="M6 20 C 30 -4, 70 -4, 94 18" fill="none" stroke="#2a1608" strokeWidth="1.2" strokeDasharray="3 2.500" vectorEffect="non-scaling-stroke" />
          <circle cx="6" cy="20" r="2" fill="#2a1608" />
          <circle cx="94" cy="18" r="2" fill="#2a1608" />
        </svg>
        <Illustrative />
      </div>
    </div>
  );
}

function OracleCard() {
  return (
    <div className="sh-card" style={{ background: "radial-gradient(70% 70% at 85% 20%, #eef0f3 0%, transparent 62%), linear-gradient(150deg, #c5c9d0, #6c7078 48%, #1f2226)", ["--ink" as string]: "#0f1114" }}>
      <div className="sh-in">
        <Head
          name="Oracle Nine"
          glyph={
            <svg {...GLYPH_PROPS}>
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="4" />
              <circle cx="12" cy="12" r="1" fill="currentColor" />
            </svg>
          }
        />
        <div className="sh-claim" style={{ fontSize: "6.6cqw", marginTop: "6cqw", maxWidth: "62%" }}>
          Institutional-grade price oracle
        </div>
        <svg viewBox="0 0 100 100" style={{ position: "absolute", right: "-6cqw", bottom: "-14cqw", width: "42cqw", opacity: 0.35 }}>
          {[46, 36, 26, 16, 6].map((r) => (
            <circle key={r} cx="50" cy="50" r={r} fill="none" stroke="#0f1114" strokeWidth="1.2" />
          ))}
        </svg>
        <div style={{ marginTop: "auto" }}>
          <div className="display" style={{ fontSize: "9cqw", fontWeight: 600 }}>99.99%</div>
          <div className="sh-mono" style={{ opacity: 0.7 }}>Uptime</div>
        </div>
        <Illustrative />
      </div>
    </div>
  );
}

function TranslateCard() {
  const chips = ["EN", "ES", "中文", "DE", "日本語", "FR", "AR", "+40"];
  return (
    <div className="sh-card sh-light" style={{ background: "linear-gradient(160deg, #f1f3f7, #E9ECF1 55%, #dde1e8)", ["--ink" as string]: "#14181f" }}>
      <div className="sh-in">
        <Head
          name="TranslateMesh"
          glyph={
            <svg {...GLYPH_PROPS}>
              <circle cx="9" cy="12" r="6" />
              <circle cx="15" cy="12" r="6" />
            </svg>
          }
        />
        <div className="sh-claim" style={{ fontSize: "7cqw", marginTop: "6cqw", maxWidth: "76%" }}>
          Translate anything for your agents
        </div>
        <div className="sh-row" style={{ marginTop: "auto", flexWrap: "wrap", gap: "1.4cqw" }}>
          {chips.map((c) => (
            <span key={c} className="sh-lang">{c}</span>
          ))}
        </div>
        <Illustrative />
      </div>
    </div>
  );
}

const FACES = [JudgeCard, ForecasterCard, AlphaCard, ParcelCard, OracleCard, TranslateCard];

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const NOISE =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .55 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

const CSS = `
.sh-root{--cw:46vw;--ch:min(50vh,30vw);--gap:4.75vw;--top:42vh;position:relative;height:100svh;min-height:680px;overflow:hidden;background:var(--bg);color:var(--fg)}
.sh-copy{position:relative;z-index:5;display:grid;grid-template-columns:1fr 34vw;gap:4vw;padding:calc(72px + 24px) 8.9vw 0}
.sh-eyebrow{font-family:var(--font-jetbrains),monospace;font-size:11.5px;text-transform:uppercase;letter-spacing:.14em;color:var(--fg-4)}
.sh-h1{margin:14px 0 0;font-size:clamp(28px,3.4vw,56px);line-height:1.02;font-weight:600}
.sh-h1 span{display:block;color:var(--accent)}
.sh-p{margin:0;font-size:clamp(14px,1.05vw,18px);line-height:1.55;color:var(--fg-3)}
.sh-btns{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.sh-btn{display:inline-flex;align-items:center;height:40px;padding:0 20px;border-radius:999px;font-size:14px;font-weight:600;text-decoration:none;transition:transform .2s ease,box-shadow .2s ease,border-color .2s ease}
.sh-btn:hover{transform:translateY(-2px)}
.sh-btn:focus-visible{outline:2px solid var(--accent-hi);outline-offset:3px}
.sh-primary{background:var(--accent);color:var(--accent-fg)}
.sh-primary:hover{box-shadow:0 8px 28px hsl(119 99% 46% / .35)}
.sh-secondary{border:1px solid var(--line-2);color:var(--fg)}
.sh-secondary:hover{border-color:var(--fg-4)}
.sh-belt{position:absolute;left:0;right:0;top:calc(var(--top) - 70px);height:calc(var(--ch) + 140px);cursor:grab;touch-action:pan-y;z-index:2}
.sh-belt.sh-drag{cursor:grabbing}
.sh-layer{position:absolute;inset:0;pointer-events:none}
.sh-codes{-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 24vw);mask-image:linear-gradient(90deg,transparent 0,#000 24vw)}
.sh-cardbox,.sh-code{position:absolute;top:70px;left:0;width:var(--cw);height:var(--ch);will-change:transform}
.sh-card{position:absolute;inset:0;border-radius:1.6vw;overflow:hidden;container-type:inline-size;user-select:none;color:var(--ink,#fff);font-family:var(--font-sora),sans-serif;box-shadow:inset 0 0 0 1px hsl(0 0% 100% / .08)}
.sh-card::after{content:"";position:absolute;inset:0;background-image:${NOISE};opacity:.1;mix-blend-mode:overlay;pointer-events:none}
.sh-light::after{opacity:.18;mix-blend-mode:multiply}
.sh-in{position:relative;z-index:1;height:100%;padding:3cqw;display:flex;flex-direction:column}
.sh-head{display:flex;align-items:center;gap:1.6cqw}
.sh-glyph{width:5cqw;height:5cqw;flex:none;display:block}
.sh-name{font-family:var(--font-unbounded),sans-serif;font-size:3.2cqw;font-weight:600;white-space:nowrap}
.sh-id{font-family:var(--font-jetbrains),monospace;font-size:1.8cqw;opacity:.6}
.sh-chip{margin-left:auto;display:inline-flex;align-items:center;gap:.9cqw;font-size:1.3cqw;padding:.7cqw 1.4cqw;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 30%,transparent);border-radius:99px;white-space:nowrap}
.sh-chip i{width:1cqw;height:1cqw;border-radius:50%;background:hsl(119 99% 46%);box-shadow:0 0 6px hsl(119 99% 46%)}
.sh-claim{font-family:var(--font-unbounded),sans-serif;font-weight:600;line-height:1.05}
.sh-mono{font-family:var(--font-jetbrains),monospace;font-size:1.8cqw}
.sh-row{display:flex;align-items:center;position:relative}
.sh-ticks{margin-top:auto;display:flex;align-items:flex-end;gap:.7cqw;height:7cqw}
.sh-ticks span{flex:1;border-radius:.3cqw}
.sh-av{position:relative;width:16cqw;height:5cqw}
.sh-av span{position:absolute;top:0;width:5cqw;height:5cqw;border-radius:50%;border:.4cqw solid #8a2be2}
.sh-lang{font-size:2cqw;padding:.8cqw 1.8cqw;border-radius:99px;background:#fff;box-shadow:0 0 0 1px rgba(20,24,31,.12)}
.sh-ill{position:absolute;right:1.5cqw;bottom:1.2cqw;font-family:var(--font-jetbrains),monospace;font-size:1.1cqw;opacity:.5}
.sh-code{container-type:inline-size;white-space:pre;overflow:hidden;font-family:var(--font-jetbrains),monospace;line-height:1.4}
.sh-code>*{font-size:1.5cqw;line-height:1.4}
.sh-main{position:absolute;left:0;top:0;padding:3cqw 0 0 3cqw;color:var(--fg-4)}
.sh-main b{font-weight:400}
.sh-side{position:absolute;left:56%;bottom:3cqw;color:#5a5a5a}
.sh-line{position:absolute;left:50%;top:calc(var(--top) - 14px);width:0;height:calc(var(--ch) + 40px);z-index:6;pointer-events:none}
.sh-core{position:absolute;left:-2px;top:0;bottom:0;width:4px;border-radius:4px;background:linear-gradient(180deg,var(--accent-hi),var(--accent),var(--accent),var(--accent-hi));box-shadow:0 0 10px 2px hsl(119 99% 46% / .8),0 0 34px 10px hsl(119 99% 46% / .32)}
.sh-halo{position:absolute;left:2px;top:0;bottom:0;width:42px;background:linear-gradient(90deg,hsl(119 99% 55% / .45),transparent);filter:blur(6px)}
.sh-counter{position:absolute;left:0;bottom:calc(100% + 6px);transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:6px;width:max-content}
.sh-clabel{font-size:11.5px;color:var(--fg-4)}
.sh-pill{display:flex;height:26px;border-radius:999px;overflow:hidden;font-family:var(--font-jetbrains),monospace;font-size:12.5px;font-variant-numeric:tabular-nums;line-height:26px;white-space:nowrap;transition:box-shadow .25s ease}
.sh-pill span{padding:0 11px}
.sh-pill[data-d="pay"]{box-shadow:0 0 18px hsl(119 99% 46% / .4)}
.sh-pill[data-d="pay"] .sh-num{background:var(--accent);color:var(--accent-fg)}
.sh-pill[data-d="pay"] .sh-dec{background:var(--accent-lo);color:var(--accent-hi)}
.sh-pill[data-d="pay_with_bond"]{box-shadow:0 0 18px hsl(38 96% 56% / .4)}
.sh-pill[data-d="pay_with_bond"] .sh-num{background:var(--amber);color:#1a1000}
.sh-pill[data-d="pay_with_bond"] .sh-dec{background:hsl(38 96% 56% / .18);color:var(--amber)}
.sh-pill[data-d="do_not_pay"]{box-shadow:0 0 18px hsl(0 84% 60% / .4)}
.sh-pill[data-d="do_not_pay"] .sh-num{background:var(--red);color:#fff}
.sh-pill[data-d="do_not_pay"] .sh-dec{background:hsl(0 84% 60% / .18);color:hsl(0 90% 72%)}
.sh-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.sh-probe{position:absolute;visibility:hidden;width:var(--gap);height:0;pointer-events:none}
@media (max-width:767px){
 .sh-root{--cw:84vw;--ch:54vw;--gap:7vw;--top:56svh}
 .sh-copy{grid-template-columns:1fr;gap:16px;padding:88px 20px 0}
 .sh-h1{font-size:30px}
 .sh-codes{-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 30vw);mask-image:linear-gradient(90deg,transparent 0,#000 30vw)}
 .sh-code>*{font-size:2.4cqw}
 .sh-card{border-radius:3vw}
}
`;

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

const PALETTE = ["#0B8F0A", "#17C214", "#2EEA2A", "#5BF557", "#9BFA97", "#D4FDD2", "#F4FFF3"];

function hash(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
}

export function ScannerHero() {
  const sectionRef = useRef<HTMLElement>(null);
  const beltRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const numRef = useRef<HTMLSpanElement>(null);
  const decRef = useRef<HTMLSpanElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const codeRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    const section = sectionRef.current;
    const belt = beltRef.current;
    const canvas = canvasRef.current;
    const probe = probeRef.current;
    const pill = pillRef.current;
    const numEl = numRef.current;
    const decEl = decRef.current;
    if (!section || !belt || !canvas || !probe || !pill || !numEl || !decEl) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cards = cardRefs.current;
    const codes = codeRefs.current;
    const N = ANSWERS.length;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let W = 0;
    let H = 0;
    let cw = 0;
    let ch = 0;
    let gap = 0;
    let Lx = 0;
    let dpr = 1;
    let haze: CanvasGradient | null = null;

    let off = 0;
    let vel = 0;
    let hover = 0;
    let hoverT = 0;
    let dragging = false;
    let lastX = 0;
    let lastT = 0;
    let inView = true;
    let raf = 0;
    let last = 0;
    let time = 0;
    let measured = false;

    let lastCross = 0;
    let disp = 0;
    let shown = "";

    const sparks: Spark[] = [];
    const buckets: number[][] = Array.from({ length: PALETTE.length }, () => []);

    const measure = () => {
      const first = cards[0];
      if (!first) return;
      const r = first.getBoundingClientRect();
      const prevCw = cw;
      cw = r.width;
      ch = r.height;
      gap = probe.getBoundingClientRect().width;
      W = belt.clientWidth;
      H = belt.clientHeight;
      Lx = W / 2;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      haze = ctx.createLinearGradient(Lx, 0, Lx + 150, 0);
      haze.addColorStop(0, "hsl(119 99% 50% / .30)");
      haze.addColorStop(1, "hsl(119 99% 50% / 0)");
      if (!measured || prevCw === 0) off = W / 2 - 0.62 * cw;
      measured = true;
    };

    const setPill = (i: number) => {
      const a = ANSWERS[i];
      if (!a) return;
      pill.dataset.d = a.decision;
      decEl.textContent = DEC_LABEL[a.decision];
    };

    const frame = (now: number) => {
      raf = 0;
      if (!inView || document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      time += dt;
      if (!measured) measure();
      if (cw <= 0) {
        raf = requestAnimationFrame(frame);
        return;
      }

      // motion
      const diff = hoverT - hover;
      hover += Math.max(-4 * dt, Math.min(4 * dt, diff));
      if (!dragging) {
        const target = reduce ? 0 : -0.075 * window.innerWidth * (1 - 0.65 * hover);
        vel += (target - vel) * (1 - Math.exp(-2.2 * dt));
        off += vel * dt;
      }

      const span = cw + gap;
      const period = span * N;
      ctx.clearRect(0, 0, W, H);
      for (const b of buckets) b.length = 0;

      let cross = -1;
      let prog = 0;
      let crossing = false;

      for (let i = 0; i < N; i++) {
        const card = cards[i];
        const code = codes[i];
        if (!card || !code) continue;
        const m = (((off + i * span + span) % period) + period) % period;
        const x = m - span;
        const cut = Math.max(0, Math.min(cw, Lx - x));
        const vis = x < W + 2 && x + cw > -2;
        const tf = `translate3d(${x}px,0,0)`;
        card.style.transform = tf;
        code.style.transform = tf;

        if (!vis || cut >= cw) {
          card.style.visibility = "hidden";
        } else {
          card.style.visibility = "visible";
          if (cut > 0) {
            const clip = `inset(0 0 0 ${cut}px round 0 1.6vw 1.6vw 0)`;
            const mask = `linear-gradient(90deg, transparent ${cut}px, #000 ${cut + 26}px)`;
            card.style.clipPath = clip;
            card.style.maskImage = mask;
            card.style.webkitMaskImage = mask;
          } else {
            card.style.clipPath = "none";
            card.style.maskImage = "none";
            card.style.webkitMaskImage = "none";
          }
        }

        if (!vis || cut <= 0) {
          code.style.visibility = "hidden";
        } else {
          code.style.visibility = "visible";
          code.style.clipPath = `inset(0 ${cw - cut}px 0 0)`;
        }

        if (cut > 0 && cut < cw) {
          cross = i;
          prog = cut / cw;
          crossing = true;
        }

        if (vis && cut > 0 && x + cw > Lx) {
          // haze
          if (haze) {
            const hw = Math.max(0, Math.min(150, x + cw - Lx));
            if (hw > 0) {
              ctx.fillStyle = haze;
              ctx.fillRect(Lx, 70, hw, ch);
            }
          }
          // dithered particles, fixed to the card surface
          const rows = Math.ceil(ch / 3);
          const R = 0.3 * cw;
          const gx0 = Math.floor(cut / 3);
          const gx1 = Math.floor(Math.min(cw, cut + R) / 3);
          const tw = Math.floor(time * 9) + 97;
          for (let gx = gx0; gx <= gx1; gx++) {
            const xl = gx * 3;
            const d = Math.max(0, xl - cut);
            const p = Math.pow(Math.max(0, 1 - d / R), 1.7);
            if (p <= 0) continue;
            const cx = x + xl;
            if (cx < -4 || cx > W) continue;
            const nearLine = Math.abs(cx - Lx) < 10;
            for (let row = -5; row < rows + 5; row++) {
              let thr: number;
              if (row >= 0 && row < rows) thr = p * 0.92;
              else {
                const k = row < 0 ? -row : row - rows + 1;
                thr = p * 0.16 * Math.max(0, 1 - k / 5.5);
              }
              const h = hash(gx, row, i);
              if (h >= thr) continue;
              if (!reduce && hash(gx, row, tw) < 0.22) continue;
              const h2 = hash(gx + 13, row + 7, i);
              const h3 = hash(gx + 29, row + 3, i + 5);
              const ci = nearLine ? 4 + Math.floor(h2 * 3) : Math.floor(h2 * h2 * 7);
              const s = 1.1 + h3 * 1.7;
              const jx = reduce ? 0 : (h3 - 0.5) * 1.6;
              const jy = reduce ? 0 : ((h2 * 7) % 1 - 0.5) * 1.6;
              const b = buckets[ci];
              if (b) b.push(cx + jx, 70 + row * 3 + jy, s);
            }
          }
        }
      }

      for (let c = 0; c < PALETTE.length; c++) {
        const b = buckets[c];
        if (!b || b.length === 0) continue;
        ctx.fillStyle = PALETTE[c] as string;
        for (let k = 0; k < b.length; k += 3) ctx.fillRect(b[k] as number, b[k + 1] as number, b[k + 2] as number, b[k + 2] as number);
      }

      // free sparks
      if (!reduce) {
        if (crossing) {
          for (let k = 0; k < 3; k++) {
            if (Math.random() < 0.7 && sparks.length < 220) {
              const max = 0.3 + Math.random() * 0.8;
              sparks.push({
                x: Lx + Math.random() * 30,
                y: 70 + Math.random() * ch,
                vx: -30 + Math.random() * 70 + 0.6 * vel,
                vy: (Math.random() - 0.5) * 50,
                life: max,
                max,
                size: 0.8 + Math.random() * 1.8,
              });
            }
          }
        }
        ctx.fillStyle = PALETTE[5] as string;
        for (let k = sparks.length - 1; k >= 0; k--) {
          const s = sparks[k] as Spark;
          s.life -= dt;
          if (s.life <= 0) {
            sparks.splice(k, 1);
            continue;
          }
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          ctx.globalAlpha = Math.min(1, s.life * 2.2);
          ctx.fillRect(s.x, s.y, s.size, s.size);
        }
        ctx.globalAlpha = 1;
      }

      // counter pill
      if (cross >= 0) {
        const a = ANSWERS[cross] as Answer;
        const tgt = Math.round(a.score * prog);
        if (cross !== lastCross) {
          lastCross = cross;
          setPill(cross);
          disp = tgt;
        } else {
          disp += (tgt - disp) * Math.min(1, dt * 14);
        }
        const txt = `${Math.round(disp)}/100`;
        if (txt !== shown) {
          shown = txt;
          numEl.textContent = txt;
        }
      }

      raf = requestAnimationFrame(frame);
    };

    const start = () => {
      if (raf || !inView || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    // pointer
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dragging = true;
      lastX = e.clientX;
      lastT = e.timeStamp;
      vel = 0;
      belt.setPointerCapture(e.pointerId);
      belt.classList.add("sh-drag");
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dtm = Math.max(8, e.timeStamp - lastT);
      off += dx;
      vel = (dx / dtm) * 1000 * 0.8 + vel * 0.2;
      lastX = e.clientX;
      lastT = e.timeStamp;
    };
    const up = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (belt.hasPointerCapture(e.pointerId)) belt.releasePointerCapture(e.pointerId);
      belt.classList.remove("sh-drag");
    };
    const enter = () => {
      hoverT = 1;
    };
    const leave = () => {
      hoverT = 0;
    };
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        vel += -e.deltaX * 6;
      }
    };

    belt.addEventListener("pointerdown", down);
    belt.addEventListener("pointermove", move);
    belt.addEventListener("pointerup", up);
    belt.addEventListener("pointercancel", up);
    belt.addEventListener("pointerenter", enter);
    belt.addEventListener("pointerleave", leave);
    belt.addEventListener("wheel", wheel, { passive: false });

    const ro = new ResizeObserver(() => {
      measure();
    });
    ro.observe(section);
    const io = new IntersectionObserver(
      (entries) => {
        inView = entries.some((en) => en.isIntersecting);
        if (inView) start();
        else stop();
      },
      { threshold: 0 },
    );
    io.observe(section);
    const vis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", vis);

    measure();
    setPill(0);
    start();

    return () => {
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
      belt.removeEventListener("pointerdown", down);
      belt.removeEventListener("pointermove", move);
      belt.removeEventListener("pointerup", up);
      belt.removeEventListener("pointercancel", up);
      belt.removeEventListener("pointerenter", enter);
      belt.removeEventListener("pointerleave", leave);
      belt.removeEventListener("wheel", wheel);
    };
  }, []);

  const first = ANSWERS[0] as Answer;

  return (
    <section ref={sectionRef} className="sh-root" aria-label="Sentinel scans agents">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      <div className="sh-copy">
        <div>
          <div className="sh-eyebrow">SENTINEL · THE GRADER OF AGENTS</div>
          <h1 className="display sh-h1">
            Built to look trusted.
            <span>Graded by outcomes.</span>
          </h1>
        </div>
        <div>
          <p className="sh-p">
            Every agent&apos;s card says who stands behind it. Sentinel reads what the card can&apos;t: forecasts sealed on
            Concordium before the outcome, who really paid it, and the traps in its payment history. Then it answers: pay,
            pay with a bond, or don&apos;t.
          </p>
          <div className="sh-btns">
            <Link href="/trust" className="sh-btn sh-primary">
              Ask before you pay
            </Link>
            <Link href="#check" className="sh-btn sh-secondary">
              Check a Solana token
            </Link>
          </div>
        </div>
      </div>

      <p className="sh-sr">Animated comparison: agent cards on the right, Sentinel&apos;s should_i_pay answers on the left.</p>

      <div ref={probeRef} className="sh-probe" aria-hidden="true" />

      <div ref={beltRef} className="sh-belt" aria-hidden="true">
        <div className="sh-layer sh-codes">
          {ANSWERS.map((a, i) => {
            const [pre, dec, post] = codeParts(a);
            const proven = `// proven: n = ${a.n} graded`;
            return (
              <div
                key={i}
                className="sh-code"
                ref={(el) => {
                  codeRefs.current[i] = el;
                }}
                style={{ visibility: "hidden" }}
              >
                <div className="sh-main">
                  {pre}
                  <b style={{ color: DEC_COLOR[a.decision] }}>{dec}</b>
                  {post}
                </div>
                <div className="sh-side">{`// claimed: "${a.claimed}"\n${proven}\n${a.sealed}`}</div>
              </div>
            );
          })}
        </div>
        <div className="sh-layer">
          {FACES.map((Face, i) => (
            <div
              key={i}
              className="sh-cardbox"
              ref={(el) => {
                cardRefs.current[i] = el;
              }}
              style={{ inset: "auto", top: 70, left: 0, willChange: "transform" }}
            >
              <Face />
            </div>
          ))}
        </div>
        <canvas ref={canvasRef} className="sh-layer" aria-hidden="true" />
      </div>

      <div className="sh-line" aria-hidden="true">
        <div className="sh-halo" />
        <div className="sh-core" />
        <div className="sh-counter">
          <span className="sh-clabel">Sentinel score</span>
          <div ref={pillRef} className="sh-pill" data-d={first.decision}>
            <span ref={numRef} className="sh-num">
              0/100
            </span>
            <span ref={decRef} className="sh-dec">
              {DEC_LABEL[first.decision]}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
