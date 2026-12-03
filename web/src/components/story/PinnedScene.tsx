"use client";
import { useEffect, useRef, useState } from "react";
import { AGENTS, DECISION_LABEL, TONE, type StoryAgent } from "./data";
import { useMedia } from "./hooks";

type Cell = "badge" | "gap" | "grade";

const ACTS = [
  { eyebrow: "I — IDENTITY · THE BADGE", l1: "Every agent has a badge.", l2: "It says who, not whether.", rail: "01 · THE BADGE" },
  { eyebrow: "II — PERFORMANCE · THE GAP", l1: "5,697 agents on mainnet.", l2: "None had a graded record.", rail: "02 · THE GAP" },
  { eyebrow: "III — SENTINEL · SHOULD I PAY?", l1: "Ask before you pay.", l2: "Get a decision you can act on.", rail: "03 · THE GRADE" },
];

const CSS = `
@keyframes ts-wipe{0%{transform:scaleX(0);transform-origin:left}50%{transform:scaleX(1);transform-origin:left}50.01%{transform:scaleX(1);transform-origin:right}100%{transform:scaleX(0);transform-origin:right}}
@keyframes ts-reveal{from{opacity:0;transform:translateX(-10px)}to{opacity:1;transform:none}}
@keyframes ts-slide{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}
.ts-wipe{animation:ts-wipe 650ms var(--ease-in-out-quart) both}
.ts-reveal{animation:ts-reveal 320ms var(--ease-out-expo) 300ms both}
.ts-slide{animation:ts-slide 420ms var(--ease-out-expo) both}
@media (prefers-reduced-motion:reduce){.ts-wipe{animation:none;opacity:0}.ts-reveal,.ts-slide{animation:none}}
`;

const chip = "inline-flex items-center gap-2 h-7 px-2.5 rounded-full border mono uppercase text-[10px] sm:text-[11px] tracking-[0.14em] whitespace-nowrap";

function Dot({ small }: { small?: boolean }) {
  return <span aria-hidden="true" className={`shrink-0 rounded-full bg-accent ${small ? "w-1.5 h-1.5" : "w-1.5 h-1.5"}`} />;
}

function StatusCell({ a, state }: { a: StoryAgent; state: Cell }) {
  const t = TONE[a.decision];
  return (
    <div className="relative flex items-center gap-2 h-9 overflow-hidden sm:w-[310px]">
      {state === "badge" && (
        <span key="badge" className={`${chip} text-accent`} style={{ borderColor: "var(--accent-lo)", background: "var(--accent-lo)" }}>
          <Dot />VERIFIED<span className="hidden sm:inline"> BY CONCORDIUM</span>
        </span>
      )}
      {state === "gap" && (
        <>
          <span key="dot" className="inline-flex items-center justify-center w-7 h-7 shrink-0" title="Verified by Concordium">
            <Dot /><span className="sr-only">Verified by Concordium</span>
          </span>
          <span key="gap" className={`${chip} ts-slide text-fg-3 border-line-2`}>NO RECORD BEFORE SENTINEL</span>
        </>
      )}
      {state === "grade" && (
        <>
          <span key="bar" aria-hidden="true" className="ts-wipe absolute inset-y-1 left-0 right-0 rounded-full" style={{ background: t.c }} />
          <span key="chip" className={`${chip} ts-reveal relative`} style={{ color: t.c, borderColor: t.c, background: t.bg }}>
            {DECISION_LABEL[a.decision]} · {a.score}
          </span>
        </>
      )}
    </div>
  );
}

function Row({ a, i, state }: { a: StoryAgent; i: number; state: Cell }) {
  return (
    <li className="grid grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-3 border-t border-line last:border-b py-2 min-h-[48px]">
      <span className="mono text-[11px] text-fg-4 tabular-nums">{String(i + 1).padStart(2, "0")}</span>
      <span className="min-w-0 text-sm sm:text-[15px] text-fg leading-tight">
        {a.name}
        <span className="mono text-[11px] text-fg-4 ml-2 hidden sm:inline">{a.live ? `#${a.tokenId}` : "illustrative"}</span>
      </span>
      <StatusCell a={a} state={state} />
    </li>
  );
}

function RowList({ cellFor }: { cellFor: (i: number) => Cell }) {
  return (
    <ol className="list-none p-0 m-0">
      {AGENTS.map((a, i) => <Row key={a.id} a={a} i={i} state={cellFor(i)} />)}
    </ol>
  );
}

function Counter({ active, final }: { active: boolean; final?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (final) { el.textContent = "5,697"; return; }
    if (!active) { el.textContent = "0"; return; }
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / 1300);
      el.textContent = Math.round(5697 * (1 - Math.pow(1 - k, 4))).toLocaleString("en-US");
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, final]);
  return (
    <div className="mt-6 md:mt-8" aria-hidden="true">
      <span ref={ref} className="display-num text-[clamp(44px,6vw,92px)] leading-none text-fg">5,697</span>
      <div className="mono text-[11px] uppercase tracking-[0.14em] text-fg-4 mt-2">Agents on mainnet · 0 graded before Sentinel</div>
    </div>
  );
}

function Headline({ n, as: Tag = "h2" }: { n: number; as?: "h2" | "div" }) {
  const A = ACTS[n];
  return (
    <>
      <div className="mono text-[11px] sm:text-xs uppercase tracking-[0.14em] text-fg-3">{A.eyebrow}</div>
      <Tag className="display uppercase mt-4 text-[clamp(24px,2.9vw,46px)] leading-[1.02]">
        {A.l1} <span className="text-accent block">{A.l2}</span>
      </Tag>
    </>
  );
}

function Note() {
  return <p className="mono text-[11px] text-fg-4 mt-3">Rows 03–06 are illustrative. 982 and 1696 are live answers from api.sentinelagent.pro.</p>;
}

function CodeBar({ show }: { show: boolean }) {
  return (
    <div className="mt-3 h-11" aria-hidden={!show}>
      {show && (
        <div key="code" className="ts-slide h-full rounded-md bg-accent text-[var(--accent-fg)] mono text-[11px] sm:text-xs flex items-center px-3 overflow-x-auto whitespace-nowrap">
          sentinel_should_i_pay {`{"agentId": 982, "priceCcd": 1}`}
        </div>
      )}
    </div>
  );
}

function StaticActs() {
  const finals: Cell[] = ["badge", "gap", "grade"];
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 py-20 md:py-28 space-y-20 md:space-y-28">
      {ACTS.map((_, n) => (
        <section key={n} className="grid md:grid-cols-[40fr_55fr] gap-10 md:gap-[5%] items-center">
          <div>
            <Headline n={n} />
            {n === 1 && <Counter active final />}
          </div>
          <div>
            <RowList cellFor={() => finals[n]} />
            {n === 2 && <CodeBar show />}
            <Note />
          </div>
        </section>
      ))}
    </div>
  );
}

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

function Pinned() {
  const wrap = useRef<HTMLDivElement>(null);
  const stick = useRef<HTMLDivElement>(null);
  const [s, setS] = useState({ act: 0, k: 0 });

  useEffect(() => {
    const w = wrap.current, st = stick.current;
    if (!w || !st) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = w.getBoundingClientRect();
      const p = clamp(-r.top / Math.max(1, r.height - window.innerHeight));
      const x = p * 3;
      for (let i = 0; i < 3; i++) st.style.setProperty(`--a${i}`, clamp(x - i).toFixed(4));
      const act = Math.min(2, Math.floor(x));
      const ap = x - act;
      const k = act === 0 || ap < 0.04 ? 0 : Math.min(6, Math.floor(((ap - 0.04) / 0.8) * 6) + 1);
      setS((prev) => (prev.act === act && prev.k === k ? prev : { act, k }));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const cellFor = (i: number): Cell => {
    if (s.act === 0) return "badge";
    if (s.act === 1) return i < s.k ? "gap" : "badge";
    return i < s.k ? "grade" : "gap";
  };

  return (
    <div ref={wrap} className="relative h-[400vh] max-md:h-[300vh]">
      <div ref={stick} className="sticky top-0 h-svh overflow-hidden flex flex-col pt-20 md:pt-24 pb-5" style={{ "--a0": 0, "--a1": 0, "--a2": 0 } as React.CSSProperties}>
        <div className="mx-auto w-full max-w-7xl px-4 sm:px-8 flex-1 min-h-0 grid md:grid-cols-[40fr_55fr] gap-x-[5%] gap-y-6 content-center md:items-center">
          <div className="grid">
            {ACTS.map((_, n) => {
              const on = s.act === n;
              return (
                <div
                  key={n}
                  aria-hidden={!on}
                  className="col-start-1 row-start-1 transition-[opacity,transform,filter] duration-500 ease-[var(--ease-out-expo)]"
                  style={{ opacity: on ? 1 : 0, transform: on ? "none" : "translateY(20px)", filter: on ? "blur(0)" : "blur(4px)", pointerEvents: on ? "auto" : "none" }}
                >
                  <Headline n={n} />
                  {n === 1 && <Counter active={s.act === 1} />}
                </div>
              );
            })}
          </div>
          <div className="min-w-0">
            <RowList cellFor={cellFor} />
            <CodeBar show={s.act === 2 && s.k >= 6} />
            <Note />
          </div>
        </div>
        <div className="mx-auto w-full max-w-7xl px-4 sm:px-8 mt-4">
          <div className="grid grid-cols-3 gap-3" role="presentation">
            {ACTS.map((A, n) => (
              <div key={n}>
                <div className={`mono text-[10px] sm:text-[11px] uppercase tracking-[0.14em] mb-2 transition-colors duration-300 ${s.act === n ? "text-fg" : "text-fg-4"}`}>{A.rail}</div>
                <div className="h-0.5 bg-line-2 overflow-hidden">
                  <div className="h-full bg-accent origin-left will-change-transform" style={{ transform: `scaleX(var(--a${n}))` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function PinnedScene() {
  const flat = useMedia("(prefers-reduced-motion: reduce), (max-height: 560px)");
  return (
    <div>
      <style>{CSS}</style>
      {flat ? <StaticActs /> : <Pinned />}
    </div>
  );
}
