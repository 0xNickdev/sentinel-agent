"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CopyButton } from "../CopyButton";
import { AGENTS, DECISION_LABEL, TONE, responseLines, snippet } from "./data";
import { useMedia } from "./hooks";

const TABS = ["MCP", "REST", "TypeScript"] as const;
const PRICES = [0.1, 1, 10];
const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";

type Phase = "idle" | "running" | "typing" | "done";

function Line({ text }: { text: string }) {
  const m = text.match(/^(\s*"decision": ")(\w+)(".*)$/);
  if (m) {
    const d = m[2] as keyof typeof TONE;
    return <div>{m[1]}<span style={{ color: TONE[d]?.c }}>{m[2]}</span>{m[3]}</div>;
  }
  return <div>{text}</div>;
}

export function AskPanel() {
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const [sel, setSel] = useState(0);
  const [price, setPrice] = useState(1);
  const [tab, setTab] = useState<(typeof TABS)[number]>("MCP");
  const [phase, setPhase] = useState<Phase>("idle");
  const [shown, setShown] = useState(0);
  const [runId, setRunId] = useState(0);
  const timers = useRef<{ t?: number; iv?: number }>({});
  const root = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const agent = AGENTS[sel];
  const lines = responseLines(agent, price);
  const total = useRef(lines.length);
  useEffect(() => { total.current = lines.length; });

  const stop = () => { window.clearTimeout(timers.current.t); window.clearInterval(timers.current.iv); };

  const run = useCallback(() => {
    stop();
    setRunId((n) => n + 1);
    if (reduced) { setShown(total.current); setPhase("done"); return; }
    setShown(0);
    setPhase("running");
    timers.current.t = window.setTimeout(() => {
      setPhase("typing");
      timers.current.iv = window.setInterval(() => {
        setShown((n) => {
          if (n + 1 >= total.current) { window.clearInterval(timers.current.iv); setPhase("done"); }
          return n + 1;
        });
      }, 18);
    }, 900);
  }, [reduced]);

  useEffect(() => () => stop(), []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (es[0].isIntersecting && !started.current) { started.current = true; run(); io.disconnect(); }
    }, { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, [run]);

  // Changing the agent or price re-runs, so the panel never shows a stale answer.
  const pick = (fn: () => void) => { fn(); window.setTimeout(run, 0); };

  const code = snippet(tab, agent.id, price);
  const tone = TONE[agent.decision];

  return (
    <section ref={root} className="mx-auto max-w-7xl px-4 sm:px-8 py-20 md:py-28" aria-labelledby="ts-ask">
      <div className="grid md:grid-cols-2 gap-6 md:gap-12 items-end">
        <h2 id="ts-ask" className="display uppercase text-[clamp(28px,3.6vw,60px)] leading-[1.02]">One call. <span className="text-accent block">Before every payment.</span></h2>
        <p className="text-fg-3 text-lg font-light leading-relaxed max-w-[48ch] md:justify-self-end">Free over MCP and REST. The answer carries every reason and a digest for your own log.</p>
      </div>

      <div className="mt-12 rounded-2xl border border-line-2 bg-bg-1 overflow-hidden grid lg:grid-cols-[5fr_7fr]">
        <div className="p-4 sm:p-6 border-b lg:border-b-0 lg:border-r border-line-2">
          <div className="label mb-3" id="ts-agents">Agent</div>
          <div role="group" aria-labelledby="ts-agents" className="space-y-1">
            {AGENTS.map((a, i) => (
              <button key={a.id} type="button" aria-pressed={sel === i} onClick={() => pick(() => setSel(i))}
                className={`w-full flex items-center justify-between gap-3 text-left rounded-lg px-3 py-2.5 border transition-colors ${focus} ${sel === i ? "bg-bg-2 border-line-2" : "border-transparent hover:bg-bg-2/60"}`}>
                <span className="min-w-0">
                  <span className="block text-sm text-fg truncate">{a.name}</span>
                  <span className="mono text-[11px] text-fg-4">{a.live ? `#${a.tokenId} · live` : "illustrative"}</span>
                </span>
                <span className="mono text-[10px] uppercase tracking-[0.14em] whitespace-nowrap" style={{ color: TONE[a.decision].c }}>{DECISION_LABEL[a.decision]} · {a.score}</span>
              </button>
            ))}
          </div>
          <div className="label mt-6 mb-3" id="ts-price">Price</div>
          <div role="group" aria-labelledby="ts-price" className="inline-flex rounded-lg border border-line-2 p-0.5">
            {PRICES.map((p) => (
              <button key={p} type="button" aria-pressed={price === p} onClick={() => pick(() => setPrice(p))}
                className={`mono text-xs px-3.5 h-8 rounded-md transition-colors ${focus} ${price === p ? "bg-fg text-[var(--bg)]" : "text-fg-3 hover:text-fg"}`}>{p} CCD</button>
            ))}
          </div>
        </div>

        <div className="min-w-0 p-4 sm:p-6 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div role="tablist" aria-label="Request format" className="flex gap-1">
              {TABS.map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                  className={`mono text-[11px] uppercase tracking-[0.14em] px-3 h-8 rounded-md transition-colors ${focus} ${tab === t ? "bg-bg-2 text-fg" : "text-fg-4 hover:text-fg-2"}`}>{t}</button>
              ))}
            </div>
            <CopyButton text={code} />
          </div>
          <pre role="tabpanel" className="mono text-xs leading-relaxed text-fg-2 bg-bg rounded-lg border border-line p-4 overflow-x-auto h-[112px] m-0 whitespace-pre">{code}</pre>

          <div className="flex items-center gap-4">
            <button type="button" onClick={run} disabled={phase === "running" || phase === "typing"} className={`pill pill-accent h-9 disabled:opacity-60 ${focus}`}>{phase === "done" ? "Run again" : "Run"}</button>
            <div className="flex-1 h-0.5 bg-line-2 overflow-hidden" aria-hidden="true">
              <div key={runId} className="h-full bg-accent origin-left" style={{ transform: phase === "idle" ? "scaleX(0)" : "scaleX(1)", animation: phase === "running" ? "ts-bar 900ms linear both" : undefined }} />
            </div>
          </div>

          <div>
            <div className="mono text-[11px] text-fg-4 mb-2">{agent.live ? "Snapshot of a live answer, 3 Dec 2026" : "Simulated · no request sent"}</div>
            <pre className="mono text-xs leading-[1.6] text-fg-2 bg-bg rounded-lg border border-line p-4 overflow-auto h-[400px] m-0 whitespace-pre" style={{ boxShadow: phase === "done" ? `inset 2px 0 0 ${tone.c}` : undefined }} aria-live="off">
              {lines.slice(0, shown).map((l, i) => <Line key={i} text={l} />)}
              {phase === "idle" && <span className="text-fg-4">Press Run to see the answer.</span>}
            </pre>
          </div>
        </div>
      </div>
      <style>{`@keyframes ts-bar{from{transform:scaleX(0)}to{transform:scaleX(1)}}`}</style>
    </section>
  );
}
