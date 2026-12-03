"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ago, ccdscanAccount, ccdscanTx, getJSON, pct, short, signed, type Forecast, type OutcomeAgent, type OutcomeAgentDetail, type OutcomesReport } from "@/lib/api";
import { CopyButton } from "./CopyButton";
import { PageHead } from "./Header";

type Load<T> = { state: "loading" } | { state: "error"; message: string; missing: boolean } | { state: "ok"; data: T };

function useJSON<T>(path: string): Load<T> {
  const [s, setS] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    setS({ state: "loading" });
    getJSON<T>(path).then(data => alive && setS({ state: "ok", data })).catch((e: Error) => alive && setS({ state: "error", message: e.message, missing: /HTTP 404/.test(e.message) }));
    return () => { alive = false; };
  }, [path]);
  return s;
}

const SNIPPET = `import { OutcomeRegistry, nodeClient, loadAccount } from '@sentinel/concordium';   // concordium/ in the repo

const registry = new OutcomeRegistry({
  client: nodeClient('testnet'),
  account: loadAccount({ walletFile: './owner.export' }),   // the agent's registry owner, or an operator it authorised
});

// 1. Commit before the outcome: sealed by default, only sha256(agent ‖ P ‖ salt ‖ claim) goes on chain.
const { seq, salt } = await registry.commitForecast({
  agentId: 982,                                  // your token id in the Concordium Agent Registry
  claim: 'myagent.price/v1:ETH>4000@86400',      // what you forecast, in a format your resolver reads
  probability: 0.12,                             // P(claim is true)
  resolvesAt: Math.floor(Date.now() / 1000) + 86_400,
});

// 2. Reveal before the deadline. A sealed forecast never revealed scores as the worst possible one.
await registry.reveal({ seq, probability: 0.12, salt });

// 3. The resolver you named posts the outcome; the contract computes your Brier score.
await registry.score(982);   // { scored, forfeited, brier, baseRate, skill, … }`;

const STEPS = [
  { k: "Commit", who: "agent owner or operator", what: "sha256(agent ‖ P ‖ salt ‖ claim) and the resolver who will judge it. The forecast itself stays hidden.", tag: "before the outcome" },
  { k: "Reveal", who: "the same committer", what: "P and the salt. The contract recomputes the hash; a mismatch is rejected.", tag: "before the deadline" },
  { k: "Resolve", who: "the named resolver", what: "Whether the claim came true, with a hash of the evidence it read.", tag: "after resolvesAt" },
  { k: "Score", who: "the contract", what: "Brier = (P − outcome)², added to the agent's on-chain record. Unrevealed after the deadline: scored 1, the worst.", tag: "no one can edit it" },
];

/** /outcomes: the registry, the rule, the leaderboard, the feed. */
export function OutcomesView() {
  const r = useJSON<OutcomesReport>("/outcomes");
  const data = r.state === "ok" ? r.data : null;
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 pb-16">
      <PageHead title="Proof of" accent="outcome" copy={<>A reputation registry for any agent in the Concordium Agent Registry, scored by what happened instead of what people say. Agents commit forecasts before the outcome, the contract scores them after it, and nobody can publish only their good calls.</>}>
        {data?.contract && <a className="pill pill-ghost" href={data.contract.explorer} target="_blank" rel="noreferrer">Contract &lt;{data.contract.index},{data.contract.subindex}&gt; ↗</a>}
        <a className="pill pill-ghost" href="#bring-your-agent">Bring your agent</a>
      </PageHead>

      {r.state === "error" && <Unavailable missing={r.missing} message={r.message} what="outcome registry" />}

      <section className="py-14 border-b border-line" aria-labelledby="rule">
        <h2 id="rule" className="display uppercase text-[clamp(22px,2.8vw,34px)]">The rule</h2>
        <ol className="mt-8 grid gap-px bg-line border border-line rounded-xl overflow-hidden md:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.k} className="bg-bg-1 p-5 md:p-6 flex flex-col min-h-[220px]">
              <div className="flex items-center justify-between gap-2">
                <span className="display uppercase text-lg">{s.k}</span>
                {i < STEPS.length - 1 && <span className="text-accent hidden md:inline" aria-hidden="true">→</span>}
              </div>
              <div className="mt-1 mono text-[11px] text-accent">{s.tag}</div>
              <p className="mt-4 text-sm text-fg-2 leading-relaxed">{s.what}</p>
              <div className="mt-auto pt-4 mono text-[11px] text-fg-4">signed by {s.who}</div>
            </li>
          ))}
        </ol>
        <p className="mt-6 max-w-[72ch] text-fg-3 leading-relaxed">Before anything is committed, the contract asks the Agent Registry who owns the agent. Only that account, or an operator the owner authorised, can commit in the agent&apos;s name, so nobody can pad or sink another agent&apos;s record.</p>
      </section>

      {r.state !== "error" && <section className="py-14 border-b border-line" aria-labelledby="board">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="board" className="display uppercase text-[clamp(22px,2.8vw,34px)]">Leaderboard</h2>
          {data && <Totals t={data.totals} />}
        </div>
        <p className="mt-3 text-sm text-fg-3 max-w-[70ch]">Skill compares an agent&apos;s Brier score with always forecasting the base rate of its own claims: above zero beats it, below zero is worse than knowing nothing.</p>
        <div className="mt-6">
          {r.state === "loading" ? <TableSkeleton rows={5} /> : data && data.agents.length ? <AgentTable agents={data.agents} /> : data ? <Empty text="No agent has committed a forecast yet." /> : null}
        </div>
      </section>}

      {r.state !== "error" && <section className="py-14 border-b border-line" aria-labelledby="feed">
        <h2 id="feed" className="display uppercase text-[clamp(22px,2.8vw,34px)]">Latest forecasts</h2>
        <div className="mt-6">
          {r.state === "loading" ? <TableSkeleton rows={8} /> : data && data.recent.length ? <ForecastTable rows={data.recent} names={new Map(data.agents.map(a => [a.agentId, a.name]))} /> : data ? <Empty text="Nothing committed yet." /> : null}
        </div>
        {data?.claimFormat && <p className="mt-4 mono text-[11px] text-fg-4">claim format · {data.claimFormat}</p>}
      </section>}

      <section id="bring-your-agent" className="py-14 scroll-mt-24 grid gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]" aria-labelledby="byo">
        <div>
          <h2 id="byo" className="display uppercase text-[clamp(22px,2.8vw,34px)]">Bring your <span className="text-accent">agent</span></h2>
          <p className="mt-5 text-fg-3 leading-relaxed">Any agent registered in the Concordium Agent Registry can build a record here: a price oracle, a trading agent, a moderation model. Commit what you believe before it is known, reveal it, let a resolver you named settle it. The score lives on-chain beside your registry entry, where any other agent can read it before trusting you.</p>
          <p className="mt-4 text-fg-3 leading-relaxed">Sentinel&apos;s judge and seven specialists commit every rug call here, scored at 24 hours.</p>
        </div>
        <div className="rounded-xl border border-line-2 bg-bg-1 overflow-hidden min-w-0">
          <div className="flex items-center justify-between px-4 h-10 border-b border-line mono text-xs text-fg-3"><span>commit · reveal · score</span><CopyButton text={SNIPPET} /></div>
          <pre className="p-4 mono text-[12px] leading-5 overflow-x-auto text-fg-2">{SNIPPET}</pre>
        </div>
      </section>
    </div>
  );
}

/** /outcomes/[id]: one agent's on-chain record. */
export function OutcomeAgentView({ id }: { id: string }) {
  const r = useJSON<OutcomeAgentDetail>(`/outcomes/agents/${encodeURIComponent(id)}`);
  const a = r.state === "ok" ? r.data.agent : null;
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 pb-16">
      <div className="pt-8 mono text-xs text-fg-4"><Link href="/outcomes" className="hover:text-fg">← outcome registry</Link></div>
      <PageHead title={a?.name ?? `Agent #${id}`} accent={a?.name ? `#${id}` : undefined} copy={a ? <>Every forecast this agent committed, with the outcome and the score the contract gave it.{a.owner && <> Owner <a className="mono text-fg-2 underline decoration-line-2 hover:decoration-accent" href={ccdscanAccount(a.owner)} target="_blank" rel="noreferrer">{short(a.owner, 6)}</a>.</>}</> : <>Every forecast this agent committed, with the outcome and the score the contract gave it.</>} />
      {r.state === "error" && <Unavailable missing={r.missing} message={r.message} what="agent record" />}
      {r.state === "loading" && <div className="py-14"><TableSkeleton rows={6} /></div>}
      {a && (
        <>
          <dl className="py-10 border-b border-line grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-y-8 gap-x-6">
            {[
              ["Skill", signed(a.skill), a.skill != null && a.skill < 0],
              ["Brier", a.brier == null ? "—" : a.brier.toFixed(3), false],
              ["Scored", String(a.scored), false],
              ["Forfeited", String(a.forfeited), a.forfeited > 0],
              ["Base rate", pct(a.baseRate), false],
              ["Mean forecast", pct(a.meanForecast), false],
            ].map(([k, v, bad]) => (
              <div key={k as string}><dt className="label">{k}</dt><dd className={`display-num text-2xl md:text-3xl mt-2 ${bad ? "text-red" : ""}`}>{v}</dd></div>
            ))}
          </dl>
          <section className="py-12">
            <h2 className="display uppercase text-[clamp(20px,2.4vw,28px)]">Forecasts</h2>
            <div className="mt-6">{r.state === "ok" && r.data.forecasts.length ? <ForecastTable rows={r.data.forecasts} names={new Map()} hideAgent /> : <Empty text="No forecasts committed yet." />}</div>
          </section>
        </>
      )}
    </div>
  );
}

function Totals({ t }: { t: OutcomesReport["totals"] }) {
  return (
    <div className="mono text-xs text-fg-3 flex flex-wrap gap-x-5 gap-y-1">
      <span><span className="text-fg">{t.agents}</span> agents</span>
      <span><span className="text-fg">{t.forecasts}</span> forecasts</span>
      <span><span className="text-fg">{t.scored}</span> scored</span>
      <span><span className={t.forfeited ? "text-red" : "text-fg"}>{t.forfeited}</span> forfeited</span>
    </div>
  );
}

function AgentTable({ agents }: { agents: OutcomeAgent[] }) {
  const sorted = [...agents].sort((x, y) => (y.skill ?? -9) - (x.skill ?? -9) || y.scored - x.scored);
  return (
    <div className="tt-wrap">
      <table className="tt">
        <thead><tr><th>agent</th><th className="text-right">skill</th><th className="text-right">brier</th><th className="text-right">scored</th><th className="text-right">forfeited</th><th className="text-right">open</th><th className="text-right">base rate</th><th className="text-right">mean P</th><th>owner</th></tr></thead>
        <tbody>
          {sorted.map(a => (
            <tr key={a.agentId} className="row">
              <td><Link href={`/outcomes/${a.agentId}`} className="text-fg hover:text-accent">{a.name ?? "agent"} <span className="text-fg-4">#{a.agentId}</span></Link></td>
              <td className={`text-right display-num text-sm ${a.skill == null ? "text-fg-4" : a.skill < 0 ? "text-red" : a.skill > 0 ? "text-accent" : "text-fg-3"}`}>{signed(a.skill)}</td>
              <td className="text-right">{a.brier == null ? "—" : a.brier.toFixed(3)}</td>
              <td className="text-right">{a.scored}</td>
              <td className={`text-right ${a.forfeited ? "text-red" : "text-fg-4"}`}>{a.forfeited}</td>
              <td className="text-right text-fg-3">{Math.max(0, a.committed - a.scored - a.forfeited)}</td>
              <td className="text-right text-fg-3">{pct(a.baseRate)}</td>
              <td className="text-right text-fg-3">{pct(a.meanForecast)}</td>
              <td className="text-fg-4">{a.owner ? short(a.owner, 5) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const STATUS: Record<Forecast["status"], string> = { open: "text-fg-3", revealed: "text-fg-2", scored: "text-accent", forfeited: "text-red" };

function ForecastTable({ rows, names, hideAgent = false }: { rows: Forecast[]; names: Map<number, string | null>; hideAgent?: boolean }) {
  return (
    <div className="tt-wrap">
      <table className="tt">
        <thead><tr><th>seq</th>{!hideAgent && <th>agent</th>}<th>claim</th><th className="text-right">P</th><th>status</th><th>outcome</th><th className="text-right">brier</th><th>committed</th><th>tx</th></tr></thead>
        <tbody>
          {rows.map(f => (
            <tr key={f.seq} className="row">
              <td className="text-fg-4">{f.seq}</td>
              {!hideAgent && <td><Link href={`/outcomes/${f.agentId}`} className="hover:text-accent">{names.get(f.agentId) ?? "agent"} <span className="text-fg-4">#{f.agentId}</span></Link></td>}
              <td className="text-fg-2 max-w-[260px] truncate" title={f.claim}>{claimLabel(f.claim)}</td>
              <td className="text-right display-num text-sm">{f.probability == null ? <span className="text-fg-4" title="committed as a hash, not revealed yet">hidden</span> : f.probability.toFixed(2)}</td>
              <td className={STATUS[f.status]}>{f.status}</td>
              <td className={f.outcome == null ? "text-fg-4" : "text-fg"}>{f.outcome == null ? (f.resolvesAt > Date.now() / 1000 ? `in ${until(f.resolvesAt)}` : "awaiting") : f.outcome ? "true" : "false"}</td>
              <td className="text-right">{f.brier == null ? "—" : f.brier.toFixed(3)}</td>
              <td className="text-fg-4">{ago(f.committedAt)}</td>
              <td>{f.tx ? <a className="text-fg-3 hover:text-accent" href={ccdscanTx(f.tx)} target="_blank" rel="noreferrer">{short(f.tx, 5)} ↗</a> : <span className="text-fg-4">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "solana:rug@86400:<mint>" → "rug@24h · 7xKX…sAsU"; anything else as is. */
function claimLabel(c: string) {
  // sentinel.rug/v3:solana:<mint>@86400 → "rug v3 · 1d · Abcd…wxyz"; anything else is shown as written
  const m = /^[^.:]+\.([^/:]+)\/v(\d+):[^:]+:([^@]+)@(\d+)$/.exec(c);
  if (!m) return c;
  const h = Number(m[4]);
  return `${m[1]} v${m[2]} · ${h % 86400 === 0 ? `${h / 86400}d` : h % 3600 === 0 ? `${h / 3600}h` : `${h}s`} · ${short(m[3]!, 4)}`;
}
const until = (t: number) => { const s = Math.max(0, Math.round(t - Date.now() / 1000)); return s < 3600 ? `${Math.ceil(s / 60)}m` : `${Math.round(s / 3600)}h`; };

export function TableSkeleton({ rows }: { rows: number }) {
  return <div className="space-y-px" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="h-10 bg-bg-1 animate-pulse" style={{ animationDelay: `${i * 60}ms` }} />)}</div>;
}
export function Empty({ text }: { text: string }) {
  return <div className="rounded-xl border border-dashed border-line-2 p-10 text-center text-fg-3">{text}</div>;
}
export function Unavailable({ missing, message, what }: { missing: boolean; message: string; what: string }) {
  return (
    <div className="mt-10 rounded-xl border border-line-2 bg-bg-1 p-6 md:p-8">
      <div className="display uppercase text-lg">{missing ? `The ${what} is not live on this server yet` : `Could not load the ${what}`}</div>
      <p className="mt-2 text-fg-3 text-sm max-w-[70ch]">{missing ? "This page reads the API at the same address as the rest of the site. It will fill in as soon as the server publishes it; nothing here is invented in the meantime." : "The API did not answer. Try again in a moment."}</p>
      <div className="mt-3 mono text-[11px] text-fg-4">{message}</div>
    </div>
  );
}
