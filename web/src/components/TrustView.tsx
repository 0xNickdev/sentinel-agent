"use client";
import { useEffect, useState } from "react";
import { ccdscanAccount, getJSON, short } from "@/lib/api";
import { CopyButton } from "./CopyButton";
import { PageHead } from "./Header";
import { Empty, TableSkeleton } from "./OutcomesView";

export interface RegistryAudit {
  network: string; at: string; agents: number; active: number; revoked: number; owners: number; topOwnerShare: number; ownersWithOneAgent: number;
  duplicateUriAgents: number; distinctUris: number; hostsTop: Array<{ host: string; agents: number }>;
  card: { match: number; mismatch: number; unreachable: number; noUri: number; matchPct: number };
  endpoints: { checked: number; live: number; livePct: number; noEndpoint: number };
  badge: { claimed: number; checked: number; valid: number; validPct: number };
  x402Claimed: number; graded: { agents: number; pct: number };
  identityBacked: { owners: number; note: string };
  comparison: { erc8004LiveEndpointPct: string; erc8004SybilReviewerPct: string; source: string };
}
interface Wilson { value: number | null; lo: number | null; hi: number | null }
interface TrackRecord {
  format: string; agentId: number; n: number; scored: number; forfeited: number; open: number; brier: number | null; baseBrier: number | null; skill: number | null; baseRate: number | null;
  hitRate: Wilson; calibration: Array<{ lo: number; hi: number; n: number; meanForecast: number | null; observed: number | null }>; medianLeadSeconds: number | null;
  source: { contract: string; firstSeq: number | null; lastSeq: number | null };
}
type Decision = "pay" | "pay_with_bond" | "do_not_pay";
interface ShouldIPay {
  format: string; network: string;
  agent: { tokenId: number; registered: boolean; status: string; owner: string | null; wallet: string | null; uri: string | null };
  badge: { valid: boolean; cardMatches: boolean; issues: string[] };
  trackRecord: TrackRecord | null; sealedElsewhere: TrackRecord | null;
  paidTrust: { flow: number; inbound: number; reachableShare: number; payers: number; seeds: number } | null;
  paidTrustFromBuyer?: { flow: number; inbound: number; reachableShare: number; payers: number; seeds: number } | null;
  traps: { repeatCharges: number; aboveQuote: number; inbound: number } | null;
  quantum?: { ready: boolean | null; alg: string | null; hybrid: boolean; bindingTx: string | null };
  decision: { decision: Decision; score: number; spendCapMultiple: number; bondShare: number; reasons: string[]; components: { record: number; paid: number; identity: number; penalties: number } };
  price: { microCcd: number | string | null; spendCapMicroCcd: number | string | null; bondMicroCcd: number | string | null };
  evidence: { graphAt: string | number | null; graphPayments: number | null; seeds: number | null; buyer?: string | null; auditAt: string | number | null; forecastsSource: string | null };
  at: string | number; digest: string;
}
interface AuditResp { audit: RegistryAudit | null; paymentGraph: { at: string | number; accounts: number; payments: number; sponsored: number; edges: number; seeds: number } | null }

type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ok"; data: T };
/** Fetches `path`; a new `nonce` re-fetches the same path (the button pressed again after an error). */
function useJSON<T>(path: string | null, nonce = 0): Load<T> {
  const [s, setS] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setS({ state: "loading" });
    getJSON<T>(path).then(data => alive && setS({ state: "ok", data })).catch((e: Error) => alive && setS({ state: "error", message: e.message }));
    return () => { alive = false; };
  }, [path, nonce]);
  return s;
}

const H2 = "display uppercase text-[clamp(22px,2.8vw,34px)]";
const n1 = (v: number | null | undefined, d = 3) => (v == null || Number.isNaN(v) ? "—" : v.toFixed(d));
const pc = (v: number | null | undefined, d = 0) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const sg = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}`);
const ccdAmt = (m: number | string | null | undefined) => (m == null ? "—" : `${(Number(m) / 1e6).toLocaleString("en", { maximumFractionDigits: 6 })} CCD`);
const hit = (h: Wilson) => (h.value == null ? "—" : `${pc(h.value)} (${pc(h.lo)}–${pc(h.hi)})`);

const STAMP: Record<Decision, { word: string; cls: string; glow: string }> = {
  pay: { word: "PAY", cls: "text-accent", glow: "rgba(30,255,18,0.10)" },
  pay_with_bond: { word: "PAY WITH BOND", cls: "text-amber", glow: "rgba(245,166,35,0.10)" },
  do_not_pay: { word: "DO NOT PAY", cls: "text-red", glow: "rgba(255,42,42,0.14)" },
};
const CHIPS: Array<[string, string]> = [["1696", "Reference Forecaster"], ["982", "Sentinel judge"], ["1651", "Busiest paid agent"], ["174", "Badge not valid"]];

const MCP = `// MCP · https://api.sentinelagent.pro/mcp
{ "name": "sentinel_should_i_pay",
  "arguments": { "agentId": 1696, "priceCcd": 2, "buyer": "<your Concordium account>" } }`;
const CURL = `curl "https://api.sentinelagent.pro/trust/agents/1696?price=2&buyer=<account>"
# → { decision: { decision: "pay" | "pay_with_bond" | "do_not_pay", score, spendCapMultiple, bondShare, reasons }, … , digest }`;
const GRADE = `# Get graded: commit a sealed forecast to outcome_registry <13060,0> (testnet)
resolver : 4Q6F8vgX8ESuH5B6kY47oZYssBFRea37ad4wE9Drx71HexJdvL   # Sentinel's resolver account
claim    : price.above/v1:coinbase:BTC-USD:<threshold>@<unix>    # resolved from the Coinbase candle at <unix>
probability : P(claim is true), sealed as sha256(agent ‖ P ‖ salt ‖ claim)
reveal   : after the outcome time. A forecast never revealed is a forfeit and scores as the worst one.`;

export function TrustView({ testnet, mainnet }: { testnet: RegistryAudit; mainnet: RegistryAudit | null }) {
  const live = useJSON<AuditResp>("/trust/audit");
  const board = useJSON<{ agents: TrackRecord[] }>("/trust/leaderboard");
  const tn = live.state === "ok" && live.data.audit ? live.data.audit : testnet;
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 pb-16">
      <PageHead title="Should I pay this" accent="agent?" copy={<>A badge says who stands behind an agent. Sentinel says whether it has been right, and who has really paid it. Before your agent pays another one, ask.</>}>
        <a className="pill pill-accent" href="#ask">Ask Sentinel</a>
        <a className="pill pill-ghost" href="#use">Use it from your agent</a>
      </PageHead>

      <Ask />

      <section className="py-14 border-b border-line" aria-labelledby="audit">
        <h2 id="audit" className={H2}>Registry audit</h2>
        <p className="mt-3 text-fg-3 max-w-[72ch] leading-relaxed">We measured the Concordium Agent Registry the way researchers measured ERC-8004: how many registered agents answer, how many hold a badge that checks out, how many have any outcome-graded record.</p>
        <div className="mt-8 space-y-12">
          <AuditBlock a={tn} liveAudit={live.state === "ok" && !!live.data.audit} />
          {mainnet && <AuditBlock a={mainnet} liveAudit={false} />}
        </div>
        {live.state === "ok" && live.data.paymentGraph && <PaymentGraph g={live.data.paymentGraph} />}
        {live.state === "error" && <p className="mt-6 mono text-[11px] text-fg-4">Showing the published snapshot. Live audit: API not reachable.</p>}
      </section>

      <section className="py-14 border-b border-line" aria-labelledby="board">
        <h2 id="board" className={H2}>Graded agents</h2>
        <p className="mt-3 text-fg-3 text-sm max-w-[70ch]">Agents with forecasts sealed on Concordium before the outcome and graded after it.</p>
        <div className="mt-6">
          {board.state === "loading" ? <TableSkeleton rows={4} /> : board.state === "error" ? <ApiDown message={board.message} /> : board.data.agents.length ? <Board rows={board.data.agents} /> : <Empty text="Records fill in as sealed forecasts resolve." />}
        </div>
      </section>

      <section id="use" className="py-14 border-b border-line scroll-mt-24" aria-labelledby="usei">
        <h2 id="usei" className={H2}>Use it from your <span className="text-accent">agent</span></h2>
        <div className="mt-8 grid gap-6 lg:grid-cols-2">
          <Code title="MCP tool call" code={MCP} />
          <Code title="REST" code={CURL} />
        </div>
        <div className="mt-6"><Code title="Get graded" code={GRADE} /></div>
      </section>

      <section className="pt-10" aria-labelledby="limits">
        <h2 id="limits" className="label">Honest limits</h2>
        <ul className="mt-3 space-y-2 text-xs text-fg-3 leading-relaxed max-w-[80ch] list-disc pl-4">
          <li>PLT stablecoin transfers are not in the payment graph yet: the wallet-proxy does not list them.</li>
          <li>The testnet payment graph is small, so paid trust is a weak signal there.</li>
          <li>Chain data cannot tell a duplicate settlement from parallel purchases, so trap penalties scale with the share of payments affected, not their count.</li>
        </ul>
      </section>
    </div>
  );
}

function Ask() {
  const [id, setId] = useState("1696");
  const [price, setPrice] = useState("");
  const [buyer, setBuyer] = useState("");
  const [q, setQ] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const idOk = /^\d{1,9}$/.test(id.trim());
  const submit = (e?: React.FormEvent, over?: string) => {
    e?.preventDefault();
    const tid = (over ?? id).trim();
    if (!/^\d{1,9}$/.test(tid)) return;
    const p = new URLSearchParams();
    if (price.trim() && Number.isFinite(Number(price))) p.set("price", price.trim());
    if (buyer.trim()) p.set("buyer", buyer.trim());
    const qs = p.toString();
    setQ(`/trust/agents/${tid}${qs ? `?${qs}` : ""}`);
    setNonce(n => n + 1);
  };
  const r = useJSON<ShouldIPay>(q, nonce);
  const input = "h-11 w-full rounded-lg bg-bg-1 border border-line-2 px-3 mono text-sm text-fg placeholder:text-fg-4 focus:border-accent outline-none";
  return (
    <section id="ask" className="py-14 border-b border-line scroll-mt-24" aria-labelledby="askh">
      <h2 id="askh" className={H2}>Ask before you pay</h2>
      <form onSubmit={submit} className="mt-8 grid gap-4 md:grid-cols-[minmax(0,0.7fr)_minmax(0,0.7fr)_minmax(0,1.6fr)_auto] md:items-end">
        <label className="block"><span className="label">Agent token id</span><input className={`${input} mt-2`} inputMode="numeric" value={id} onChange={e => setId(e.target.value)} aria-invalid={!idOk} /></label>
        <label className="block"><span className="label">Price (CCD, optional)</span><input className={`${input} mt-2`} inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="2" /></label>
        <label className="block"><span className="label">Buyer account (optional)</span><input className={`${input} mt-2`} value={buyer} onChange={e => setBuyer(e.target.value)} placeholder="4Q6F…" spellCheck={false} /></label>
        <button type="submit" disabled={!idOk} className="pill pill-accent h-11 disabled:opacity-40">Should I pay?</button>
      </form>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Quick picks">
        {CHIPS.map(([t, l]) => (
          <button key={t} type="button" onClick={() => { setId(t); submit(undefined, t); }} className={`pill pill-ghost h-8 text-xs ${id === t ? "border-accent text-accent" : ""}`}>#{t}{l && <span className="text-fg-3 font-normal"> {l}</span>}</button>
        ))}
      </div>
      <div className="mt-10" aria-live="polite" aria-busy={!!q && r.state === "loading"}>
        {!q ? <Empty text="Pick an agent and ask. The answer is computed from sealed forecasts, paid trust and payment history." />
          : r.state === "loading" ? <TableSkeleton rows={5} />
          : r.state === "error" ? <ApiDown message={r.message} />
          : <Result d={r.data} />}
      </div>
    </section>
  );
}

function ApiDown({ message }: { message: string }) {
  return (
    <div role="alert" className="rounded-xl border border-line-2 bg-bg-1 p-6">
      <div className="display uppercase text-lg">API not reachable</div>
      <p className="mt-2 text-fg-3 text-sm max-w-[70ch]">The Sentinel server did not answer, so no live answer can be shown. Nothing here is invented in the meantime.</p>
      <div className="mt-3 mono text-[11px] text-fg-4">{message}</div>
    </div>
  );
}

function Result({ d }: { d: ShouldIPay }) {
  const s = STAMP[d.decision.decision] ?? STAMP.do_not_pay;
  const c = d.decision.components;
  const tr = d.trackRecord ?? d.sealedElsewhere;
  return (
    <div className="relative animate-fade-up">
      <div className="pointer-events-none absolute -inset-16" style={{ background: `radial-gradient(ellipse at center, ${s.glow}, transparent 60%)` }} aria-hidden="true" />
      <div className="relative text-center">
        <div className="mono text-fg-3">agent #{d.agent.tokenId} · {d.agent.status}{d.agent.owner && <> · owner <a className="hover:text-fg underline decoration-line-2" href={ccdscanAccount(d.agent.owner, d.network)} target="_blank" rel="noreferrer">{short(d.agent.owner, 6)}</a></>}</div>
        <div className={`display mt-2 text-[clamp(44px,9vw,128px)] leading-none ${s.cls}`}>{s.word}</div>
        <div className="mt-3 display-num text-2xl md:text-3xl"><span className={s.cls}>{Math.round(d.decision.score)}</span><span className="text-fg-4">/100 trust</span></div>
      </div>

      <div className="relative mt-10 grid gap-6 lg:grid-cols-2">
        <Card title="Score breakdown">
          {([["Record", c.record, 45], ["Paid trust", c.paid, 25], ["Identity", c.identity, 30], ["Penalties", Math.abs(c.penalties), 50]] as const).map(([k, v, max]) => <Bar key={k} label={k} v={v} max={max} bad={k === "Penalties"} />)}
          <div className="mt-4 text-[11px] mono text-fg-4">badge {d.badge.valid ? "valid" : "not valid"} · card {d.badge.cardMatches ? "matches" : "does not match"}{d.badge.issues.length > 0 && ` · ${d.badge.issues.join(", ")}`}</div>
          {d.quantum && <div className="mt-1 text-[11px] mono text-fg-4">post-quantum · {d.quantum.ready === true ? <span className="text-accent">{d.quantum.alg}{d.quantum.hybrid ? " + Ed25519 hybrid" : ""}{d.quantum.bindingTx ? " · key bound on chain" : ""}</span> : d.quantum.ready === false ? "no PQ signing key published" : "unknown"} · not scored</div>}
        </Card>
        <Card title="Reasons">
          <ul className="space-y-2 text-sm text-fg-2 leading-relaxed list-disc pl-4">{d.decision.reasons.length ? d.decision.reasons.map((x, i) => <li key={i}>{x}</li>) : <li>No reasons returned.</li>}</ul>
          <dl className="mt-5 grid grid-cols-3 gap-4">
            <Kv k="Spend cap" v={d.price.spendCapMicroCcd != null ? ccdAmt(d.price.spendCapMicroCcd) : `${d.decision.spendCapMultiple}× price`} />
            <Kv k="Bond" v={d.price.bondMicroCcd != null ? ccdAmt(d.price.bondMicroCcd) : pc(d.decision.bondShare)} />
            <Kv k="Price" v={ccdAmt(d.price.microCcd)} />
          </dl>
        </Card>
        <Card title={d.trackRecord ? "Track record (sealed on Concordium)" : d.sealedElsewhere ? "Track record (sealed elsewhere)" : "Track record"}>
          {tr ? <Record t={tr} /> : <p className="text-sm text-fg-3">No graded forecasts for this agent yet. An agent with no record cannot score above the unproven level.</p>}
        </Card>
        <Card title="Paid trust and traps">
          {d.paidTrust ? (
            <dl className="grid grid-cols-3 gap-4">
              <Kv k="Reachable share" v={pc(d.paidTrust.reachableShare, 1)} />
              <Kv k="Payers" v={String(d.paidTrust.payers)} />
              <Kv k="Seeds" v={String(d.paidTrust.seeds)} />
            </dl>
          ) : <p className="text-sm text-fg-3">No payment-graph data for this agent.</p>}
          {d.traps ? (
            <dl className="mt-5 grid grid-cols-3 gap-4">
              <Kv k="Repeat charges" v={String(d.traps.repeatCharges)} bad={d.traps.repeatCharges > 0} />
              <Kv k="Above quote" v={String(d.traps.aboveQuote)} bad={d.traps.aboveQuote > 0} />
              <Kv k="Inbound" v={String(d.traps.inbound)} />
            </dl>
          ) : <p className="mt-4 text-sm text-fg-3">No payment history to check for traps.</p>}
          <p className="mt-4 text-[11px] text-fg-4 mono">trust flows only from accounts holding a valid Verified by Concordium badge{d.paidTrustFromBuyer && d.paidTrustFromBuyer.inbound > 0 ? ` · ${Math.round(d.paidTrustFromBuyer.reachableShare * 100)}% of its income traces back to your account (shown, not scored)` : ""}</p>
        </Card>
      </div>

      <div className="relative mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-bg-1 px-4 py-3">
        <span className="label">Digest</span>
        <code className="mono text-xs text-fg-2 break-all flex-1 min-w-0">{d.digest}</code>
        <CopyButton text={d.digest} />
      </div>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="rounded-xl border border-line-2 bg-bg-1 p-5 md:p-6 min-w-0"><h3 className="label mb-4">{title}</h3>{children}</div>;
}
function Kv({ k, v, bad }: { k: string; v: string; bad?: boolean }) {
  return <div className="min-w-0"><dt className="label">{k}</dt><dd className={`display-num text-lg mt-1 break-words ${bad ? "text-red" : ""}`}>{v}</dd></div>;
}
/** One score component, in points out of the most it can contribute (see decide() in concordium/src/trust.ts). */
function Bar({ label, v, max, bad }: { label: string; v: number; max: number; bad?: boolean }) {
  const w = Math.max(0, Math.min(100, (Math.abs(v) / max) * 100));
  return (
    <div className="mb-3">
      <div className="flex justify-between text-xs"><span className="text-fg-3">{label}</span><span className="mono text-fg-2">{bad && v > 0 ? "−" : ""}{Math.round(v)}<span className="text-fg-4"> / {max}</span></span></div>
      <div className="mt-1 h-1.5 rounded-full bg-bg-2 overflow-hidden" role="img" aria-label={`${label} ${Math.round(v)} of ${max}`}><div className={`h-full rounded-full ${bad ? "bg-red" : "bg-accent"}`} style={{ width: `${w}%` }} /></div>
    </div>
  );
}

function Record({ t }: { t: TrackRecord }) {
  return (
    <div>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Kv k="Forecasts" v={`${t.scored}/${t.n}`} />
        <Kv k="Brier" v={n1(t.brier)} />
        <Kv k="Skill" v={sg(t.skill)} bad={t.skill != null && t.skill < 0} />
        <Kv k="Hit rate" v={hit(t.hitRate)} />
      </dl>
      <div className="mt-2 mono text-[11px] text-fg-4">{t.forfeited} forfeited · {t.open} open · base rate {pc(t.baseRate)}</div>
      <Calibration bins={t.calibration} />
    </div>
  );
}

/** Reliability diagram: forecast on x, observed frequency on y, dot size by n; the diagonal is perfect calibration. */
function Calibration({ bins }: { bins: TrackRecord["calibration"] }) {
  const pts = bins.filter(b => b.n > 0 && b.meanForecast != null && b.observed != null);
  if (!pts.length) return null;
  const maxN = Math.max(...pts.map(b => b.n));
  return (
    <figure className="mt-4">
      <svg viewBox="0 0 100 100" className="w-32 h-32 rounded-lg bg-bg border border-line" role="img" aria-label={`Calibration: ${pts.map(b => `forecast ${pc(b.meanForecast)} observed ${pc(b.observed)} over ${b.n}`).join("; ")}`}>
        <line x1="6" y1="94" x2="94" y2="6" stroke="var(--line-2)" strokeDasharray="3 3" />
        {pts.map((b, i) => <circle key={i} cx={6 + b.meanForecast! * 88} cy={94 - b.observed! * 88} r={2.5 + 4 * Math.sqrt(b.n / maxN)} fill="var(--accent)" fillOpacity="0.8" />)}
      </svg>
      <figcaption className="mt-1 mono text-[10px] text-fg-4">calibration · forecast → observed</figcaption>
    </figure>
  );
}

function AuditBlock({ a, liveAudit }: { a: RegistryAudit; liveAudit: boolean }) {
  const validShare = a.active > 0 ? (a.badge.valid / a.active) * 100 : 0;
  const tiles: Array<[string, string, string, boolean?]> = [
    ["Answer", `${a.endpoints.livePct}%`, `any response below HTTP 500 · ERC-8004 (stricter test): ${a.comparison.erc8004LiveEndpointPct}`],
    ["Graded", `${a.graded.agents}`, `agents with any outcome-graded record (${a.graded.pct}%)`, a.graded.agents === 0],
    ["Valid badge", `${validShare.toFixed(1)}%`, `${a.badge.valid} of ${a.active} active agents · ${a.badge.claimed} claim one`],
    ["Card match", `${a.card.matchPct}%`, `${a.card.match} cards match their on-chain hash · ${a.card.mismatch} mismatch · ${a.card.unreachable} unreachable`],
    ["Agents", a.agents.toLocaleString("en"), `${a.active} active · ${a.revoked} revoked · ${a.owners} owners · top owner ${a.topOwnerShare}%`],
    ["x402", String(a.x402Claimed), "agents claim x402 payments"],
  ];
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="display uppercase text-lg">Concordium {a.network}</h3>
        <span className="mono text-[11px] text-fg-4">{liveAudit ? "live" : "snapshot"} · {new Date(a.at).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
      </div>
      <p className="mt-3 text-fg-2 max-w-[80ch] leading-relaxed">
        <span className="text-accent">{a.endpoints.livePct}%</span> of registered agents respond at their endpoint (ERC-8004, on a stricter test: {a.comparison.erc8004LiveEndpointPct}); {a.graded.agents === 0 ? "none" : a.graded.agents} had any outcome-graded record before Sentinel; <span className="text-accent">{a.badge.valid}</span> of those checked hold a valid badge.
      </p>
      <dl className="mt-6 grid gap-px bg-line border border-line rounded-xl overflow-hidden grid-cols-2 lg:grid-cols-3">
        {tiles.map(([k, v, note, warn]) => (
          <div key={k} className="bg-bg-1 p-4 md:p-5">
            <dt className="label">{k}</dt>
            <dd className={`display-num text-3xl md:text-4xl mt-2 ${warn ? "text-amber" : ""}`}>{v}</dd>
            <dd className="mt-2 text-xs text-fg-3 leading-relaxed">{note}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-6 grid gap-8 md:grid-cols-2">
        <div>
          <h4 className="label">Top hosts</h4>
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {a.hostsTop.map(h => <li key={h.host} className="flex justify-between gap-4 py-2 text-sm"><span className="mono text-fg-2 truncate">{h.host}</span><span className="mono text-fg-3">{h.agents}</span></li>)}
          </ul>
          <p className="mt-2 mono text-[11px] text-fg-4">{a.duplicateUriAgents} agents share a URI · {a.distinctUris} distinct URIs</p>
        </div>
        <div>
          <h4 className="label">Identity-backed owners</h4>
          <p className="mt-3 text-sm text-fg-3 leading-relaxed">{a.identityBacked.note}</p>
          <p className="mt-4 text-xs text-fg-4 leading-relaxed">For comparison, published measurements of ERC-8004 found {a.comparison.erc8004LiveEndpointPct} of registrations with a live endpoint and {a.comparison.erc8004SybilReviewerPct} of reviewers Sybil.</p>
        </div>
      </div>
    </div>
  );
}

function PaymentGraph({ g }: { g: NonNullable<AuditResp["paymentGraph"]> }) {
  return <p className="mt-8 mono text-xs text-fg-3">payment graph · {g.accounts} accounts · {g.payments} payments · {g.sponsored} sponsored · {g.edges} edges · {g.seeds} badge seeds</p>;
}

function Board({ rows }: { rows: TrackRecord[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-sm min-w-[560px]">
        <thead><tr className="text-left bg-bg-1 border-b border-line">{["Agent", "n", "Brier", "Skill", "Hit rate"].map(h => <th key={h} scope="col" className="label px-4 py-3">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">
          {rows.map(t => (
            <tr key={t.agentId}>
              <td className="px-4 py-3 mono">#{t.agentId}</td>
              <td className="px-4 py-3 mono">{t.scored}</td>
              <td className="px-4 py-3 mono">{n1(t.brier)}</td>
              <td className={`px-4 py-3 mono ${t.skill != null && t.skill < 0 ? "text-red" : t.skill != null && t.skill > 0 ? "text-accent" : ""}`}>{sg(t.skill)}</td>
              <td className="px-4 py-3 mono">{hit(t.hitRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Code({ title, code }: { title: string; code: string }) {
  return (
    <div className="rounded-xl border border-line-2 bg-bg-1 overflow-hidden min-w-0">
      <div className="flex items-center justify-between px-4 h-10 border-b border-line mono text-xs text-fg-3"><span>{title}</span><CopyButton text={code} /></div>
      <pre className="p-4 mono text-[12px] leading-5 overflow-x-auto text-fg-2">{code}</pre>
    </div>
  );
}
