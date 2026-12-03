"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ago, ccd, ccdscanTx, getJSON, pct, short, type CoverPolicy, type CoverQuote, type CoverReport, type VerdictSummary } from "@/lib/api";
import { WORD } from "@/lib/verdict";
import { CopyButton } from "./CopyButton";
import { PageHead } from "./Header";
import { Empty, TableSkeleton, Unavailable } from "./OutcomesView";

const HEX64 = /^[0-9a-f]{64}$/i;

const BUY = `# 1. Quote: free, valid for the quote window after the verdict was sealed
GET /cover/quote?digest=<verdict digest>&payout=10

# 2. Buy over x402: the 402 names the premium, the agent signs, the facilitator pays the fee
POST /x402/cover?digest=<verdict digest>&payout=10
→ 402 PAYMENT-REQUIRED { amount: <premium in microCCD>, asset: "CCD", payTo: <cover pool> }
→ 200 PAYMENT-RESPONSE { transaction } · { policy }

# Or let Guard do it after an allow
const guard = createGuard({ pay, cover: { payoutCcd: 10, maxPremiumCcd: 1 } });`;

/** /cover: the formula, a live quote, the actuarial book, every policy. */
export function CoverView() {
  const [r, setR] = useState<{ state: "loading" } | { state: "error"; message: string; missing: boolean } | { state: "ok"; data: CoverReport }>({ state: "loading" });
  useEffect(() => {
    getJSON<CoverReport>("/cover").then(data => setR({ state: "ok", data })).catch((e: Error) => setR({ state: "error", message: e.message, missing: /HTTP 404/.test(e.message) }));
  }, []);
  const data = r.state === "ok" ? r.data : null;
  const t = data?.terms;
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 pb-16">
      <PageHead title="Rug" accent="cover" copy={<>Insurance on a trade, priced from the probability Sentinel sealed on Concordium with the verdict. If the token is graded rugged {t ? `within ${hours(t.horizonSec)}` : "within a day"}, the payout goes to the buyer automatically. The price is the forecast: a dishonest probability loses money in public.</>}>
        {data?.pool && <a className="pill pill-ghost" href={data.pool.explorer} target="_blank" rel="noreferrer">Cover pool {short(data.pool.account, 5)} ↗</a>}
        <a className="pill pill-ghost" href="#buy">How an agent buys</a>
      </PageHead>

      {r.state === "error" && <Unavailable missing={r.missing} message={r.message} what="cover book" />}

      <section className="py-14 border-b border-line grid gap-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]" aria-labelledby="price">
        <div>
          <h2 id="price" className="display uppercase text-[clamp(22px,2.8vw,34px)]">The price</h2>
          <div className="mt-8 display text-[clamp(22px,3.4vw,44px)] leading-tight tracking-[-0.03em]">
            <span className="text-fg-3">premium =</span> <span className="text-accent">P(rug)</span> <span className="text-fg-4">×</span> payout <span className="text-fg-4">×</span> (1 + load)
          </div>
          <p className="mt-6 max-w-[64ch] text-fg-3 leading-relaxed">P(rug) is the calibrated probability sealed with the verdict before anyone knew the outcome, fitted on every call already graded. The load is the margin that keeps the pool solvent while the record is short. Cover is only sold shortly after the verdict, so nobody buys it after watching the chart turn.</p>
          <dl className="mt-8 grid grid-cols-2 sm:grid-cols-4 gap-6">
            {[
              ["load", t ? pct(t.load) : "—"],
              ["max payout", t ? ccd(t.maxPayoutMicroCcd) : "—"],
              ["quote window", t ? mins(t.quoteWindowSec) : "—"],
              ["uninsurable above", t ? `P ${t.maxProbability.toFixed(2)}` : "—"],
            ].map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="mt-2 display-num text-xl">{r.state === "loading" ? <span className="shimmer">—</span> : v}</dd></div>)}
          </dl>
        </div>
        <Quote />
      </section>

      {r.state !== "error" && <section className="py-14 border-b border-line" aria-labelledby="book">
        <h2 id="book" className="display uppercase text-[clamp(22px,2.8vw,34px)]">The book</h2>
        <p className="mt-3 max-w-[70ch] text-fg-3 leading-relaxed">If the probabilities are honest, what the pool pays out tracks what it expected to pay out. Realised over expected near 1 is calibration you can audit in CCD; far below means the probabilities were set too high, far above means they were set too low.</p>
        {r.state === "loading" && <div className="mt-8"><TableSkeleton rows={3} /></div>}
        {data && <Book b={data.book} />}
      </section>}

      {r.state !== "error" && <section className="py-14 border-b border-line" aria-labelledby="policies">
        <h2 id="policies" className="display uppercase text-[clamp(22px,2.8vw,34px)]">Policies</h2>
        <div className="mt-6">{r.state === "loading" ? <TableSkeleton rows={6} /> : data && data.policies.length ? <Policies rows={data.policies} /> : data ? <Empty text="No cover sold yet. The first policy will appear here with its payment and, if it pays, its payout transaction." /> : null}</div>
      </section>}

      <section id="buy" className="py-14 scroll-mt-24 grid gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]" aria-labelledby="buy-h">
        <div>
          <h2 id="buy-h" className="display uppercase text-[clamp(22px,2.8vw,34px)]">How an agent <span className="text-accent">buys</span></h2>
          <p className="mt-5 text-fg-3 leading-relaxed">Cover rides the same x402 rails as verdicts: the premium is the price in the 402, the payment is a sponsored Concordium transfer, and the policy is recorded only after it settles. A policy names the verdict it was priced from, so the payout memo points back to the sealed call.</p>
          <p className="mt-4 text-fg-3 leading-relaxed">Sentinel Guard can buy it right after an allow, under the agent&apos;s spend lock. <Link href="/docs#mandates" className="text-fg underline decoration-line-2 hover:decoration-accent">Mandates</Link></p>
        </div>
        <div className="rounded-xl border border-line-2 bg-bg-1 overflow-hidden min-w-0">
          <div className="flex items-center justify-between px-4 h-10 border-b border-line mono text-xs text-fg-3"><span>quote · pay · covered</span><CopyButton text={BUY} /></div>
          <pre className="p-4 mono text-[12px] leading-5 overflow-x-auto text-fg-2">{BUY}</pre>
        </div>
      </section>
    </div>
  );
}

function Quote() {
  const [digest, setDigest] = useState("");
  const [payout, setPayout] = useState("10");
  const [q, setQ] = useState<{ state: "idle" } | { state: "busy" } | { state: "ok"; q: CoverQuote } | { state: "error"; message: string }>({ state: "idle" });
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(i); }, []);
  const valid = HEX64.test(digest.trim()) && Number(payout) > 0;
  const run = () => {
    if (!valid) return;
    setQ({ state: "busy" });
    getJSON<CoverQuote>(`/cover/quote?digest=${digest.trim().toLowerCase()}&payout=${encodeURIComponent(payout)}`)
      .then(x => setQ({ state: "ok", q: x }))
      .catch((e: Error) => setQ({ state: "error", message: /HTTP 404/.test(e.message) ? "No quote: the verdict is unknown here, or cover is not live on this server yet." : e.message }));
  };
  const latest = () => getJSON<VerdictSummary[]>("/verdicts?limit=1").then(v => { if (v[0]) setDigest(v[0].digest); }).catch(() => undefined);
  const left = q.state === "ok" ? Math.round(q.q.validUntil - Date.now() / 1000) : 0;
  return (
    <form className="panel p-5 md:p-6 self-start" onSubmit={e => { e.preventDefault(); run(); }} aria-labelledby="quote-h">
      <div className="flex items-center justify-between gap-3"><h3 id="quote-h" className="display uppercase text-lg">Get a quote</h3><button type="button" onClick={latest} className="text-xs text-fg-3 hover:text-accent underline decoration-line-2">use the latest verdict</button></div>
      <label className="block mt-5">
        <span className="label">verdict digest</span>
        <input value={digest} onChange={e => setDigest(e.target.value)} spellCheck={false} placeholder="64 hex characters from an audit record" className="mt-2 w-full h-11 px-3 rounded-lg bg-bg border border-line-2 mono text-xs outline-none focus:border-accent placeholder:text-fg-4" />
      </label>
      <label className="block mt-4">
        <span className="label">payout if it rugs</span>
        <div className="mt-2 flex items-center rounded-lg bg-bg border border-line-2 focus-within:border-accent">
          <input value={payout} onChange={e => setPayout(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" className="flex-1 h-11 px-3 bg-transparent mono text-sm outline-none" aria-label="Payout in CCD" />
          <span className="px-3 mono text-xs text-fg-4">CCD</span>
        </div>
      </label>
      <button type="submit" disabled={!valid || q.state === "busy"} className="mt-5 w-full btn-hero bg-accent text-[hsl(0_0%_4%)] hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed">{q.state === "busy" ? "Pricing…" : "Price it"}</button>
      <div className="mt-5 min-h-[96px]" aria-live="polite">
        {q.state === "error" && <p className="text-sm text-fg-3">{q.message}</p>}
        {q.state === "ok" && (q.q.insurable ? (
          <div>
            <div className="flex items-baseline justify-between gap-3"><span className="label">premium</span><span className="display-num text-3xl text-accent">{ccd(q.q.premium)}</span></div>
            <div className="mt-3 mono text-xs text-fg-3 leading-6">
              <span className={`band-${q.q.verdict}`}>{WORD[q.q.verdict]}</span> · P(rug) {q.q.probability.toFixed(3)} × {ccd(q.q.payout)} × {(1 + q.q.load).toFixed(2)}<br />
              covers {hours(q.q.horizonSec)} · {left > 0 ? `quote valid ${mins(left)}` : "quote expired, price it again"}
            </div>
          </div>
        ) : <p className="text-sm text-fg-2"><span className="text-amber">Not insurable.</span> {q.q.reason ?? "This verdict is outside the cover terms."}</p>)}
        {q.state === "idle" && <p className="text-sm text-fg-4">Paste the digest of a verdict sealed in the last few minutes, or take the latest one.</p>}
      </div>
    </form>
  );
}

function Book({ b }: { b: CoverReport["book"] }) {
  const vals = [Number(b.premiums), Number(b.expectedLoss), Number(b.realizedLoss)];
  const max = Math.max(1, ...vals);
  const bars = [
    { k: "premiums collected", v: b.premiums, c: "var(--fg)" },
    { k: "expected loss · Σ P × payout", v: b.expectedLoss, c: "var(--accent)" },
    { k: "realised loss · paid out", v: b.realizedLoss, c: Number(b.realizedLoss) > Number(b.premiums) ? "var(--red)" : "var(--fg-3)" },
  ];
  return (
    <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)]">
      <div className="space-y-6">
        {bars.map(x => (
          <div key={x.k}>
            <div className="flex items-baseline justify-between gap-3"><span className="text-sm text-fg-3">{x.k}</span><span className="display-num text-lg">{ccd(x.v)}</span></div>
            <div className="mt-2 h-2 rounded-full bg-bg-2 overflow-hidden"><div className="h-full rounded-full origin-left animate-fade-in" style={{ width: `${(Number(x.v) / max) * 100}%`, background: x.c }} /></div>
          </div>
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-6 content-start">
        <div><dt className="label">realised / expected</dt><dd className={`mt-2 display-num text-3xl ${b.calibration == null ? "text-fg-4" : Math.abs(b.calibration - 1) <= 0.25 ? "text-accent" : "text-amber"}`}>{b.calibration == null ? "—" : b.calibration.toFixed(2)}</dd></div>
        <div><dt className="label">loss ratio</dt><dd className="mt-2 display-num text-3xl">{b.lossRatio == null ? "—" : pct(b.lossRatio)}</dd></div>
        <div><dt className="label">policies</dt><dd className="mt-2 display-num text-xl">{b.policies}<span className="text-fg-4 text-sm"> · {b.open} open · {b.paid} paid</span></dd></div>
        <div><dt className="label">open exposure</dt><dd className="mt-2 display-num text-xl">{ccd(b.openExposure)}</dd></div>
      </dl>
    </div>
  );
}

const PSTATUS: Record<CoverPolicy["status"], string> = { open: "text-fg-2", paid: "text-red", expired: "text-fg-4", failed: "text-amber" };

function Policies({ rows }: { rows: CoverPolicy[] }) {
  return (
    <div className="tt-wrap">
      <table className="tt">
        <thead><tr><th>bought</th><th>verdict</th><th>token</th><th className="text-right">P(rug)</th><th className="text-right">premium</th><th className="text-right">payout</th><th>status</th><th>payer</th><th>payment</th><th>payout tx</th></tr></thead>
        <tbody>
          {rows.map(p => (
            <tr key={p.id} className="row">
              <td className="text-fg-4">{ago(p.at)}</td>
              <td><Link href={`/audit/${p.digest}`} className={`band-${p.verdict} hover:underline`}>{WORD[p.verdict]}</Link></td>
              <td className="text-fg-3">{short(p.mint, 4)}</td>
              <td className="text-right">{p.probability.toFixed(3)}</td>
              <td className="text-right">{ccd(p.premium)}</td>
              <td className="text-right text-fg">{ccd(p.payout)}</td>
              <td className={PSTATUS[p.status]} title={p.reason ?? undefined}>{p.status}{p.status === "open" && p.expiresAt > Date.now() / 1000 ? ` · ${mins(Math.round(p.expiresAt - Date.now() / 1000))} left` : ""}</td>
              <td className="text-fg-4">{short(p.payer, 4)}</td>
              <td><a className="text-fg-3 hover:text-accent" href={ccdscanTx(p.paymentTx)} target="_blank" rel="noreferrer">{short(p.paymentTx, 4)} ↗</a></td>
              <td>{p.payoutTx ? <a className="text-red hover:text-accent" href={ccdscanTx(p.payoutTx)} target="_blank" rel="noreferrer">{short(p.payoutTx, 4)} ↗</a> : <span className="text-fg-4">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const hours = (s: number) => (s % 3600 === 0 ? `${s / 3600} h` : `${Math.round(s / 60)} min`);
const mins = (s: number) => (s >= 3600 ? `${Math.round(s / 3600)} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);
