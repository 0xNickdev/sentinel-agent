import Link from "next/link";
import { notFound } from "next/navigation";
import { ccdscanTx, horizonLabel, serverApi, short, solscan, usd, type Verdict } from "@/lib/api";
import { WORD, normalise } from "@/lib/verdict";
import { VerifySignature } from "@/components/VerifySignature";
import { FindingCards } from "@/components/FindingCards";
import { MoneyFlow } from "@/components/MoneyFlow";
import { ConnectionGraph } from "@/components/ConnectionGraph";
import { OutcomeTable } from "@/components/Outcomes";
import { Transcript } from "@/components/Transcript";
import { CopyButton } from "@/components/CopyButton";
import { Disclosure } from "@/components/Disclosure";

export const dynamic = "force-dynamic";

const WEIGHT: Record<string, string> = { decisive: "text-accent", supporting: "text-fg", discounted: "text-fg-3", ignored: "text-fg-4" };
const fmtTime = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/**
 * One sealed verdict, read top-down: the answer and why in one card, the swarm in one table, and everything a sceptic
 * might want (full reasoning, the counter-argument, evidence, outcomes, proof) folded underneath.
 */
export default async function AuditRecord({ params }: { params: Promise<{ digest: string }> }) {
  const { digest } = await params;
  if (!/^[0-9a-f]{64}$/.test(digest)) notFound();
  const res = await fetch(`${serverApi()}/verdicts/${digest}`, { cache: "no-store" }).catch(() => null);
  if (!res || !res.ok) notFound();
  const raw = (await res.json()) as Verdict;
  const v = normalise(raw);
  const m = v.evidence.market;
  const outcomes = [...(v.outcomes ?? [])].sort((a, b) => a.horizon - b.horizon);
  const p = v.probability?.rug ?? null;
  const reasoning = v.reasoning ? v.reasoning.split(/\n\s*\n/) : [];
  const name = m?.name || m?.symbol || "Unnamed token";

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-8 pt-24 pb-20">
      <Link href="/audit" className="text-sm text-fg-4 hover:text-fg">← All records</Link>

      {/* ── The answer ─────────────────────────────────────────── */}
      <header className="mt-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{name}</h1>
          {m?.symbol && m.symbol !== name && <span className="text-fg-3">${m.symbol}</span>}
          <a href={solscan(v.mint)} target="_blank" rel="noreferrer" className="mono text-xs text-fg-4 hover:text-fg">{short(v.mint, 6)} ↗</a>
        </div>
        <p className="mt-1 text-sm text-fg-4">
          Sealed {fmtTime(v.stored?.at ?? v.at)}
          {v.attestation.concordiumTx && <> · <a className="hover:text-fg underline-offset-4 hover:underline" href={ccdscanTx(v.attestation.concordiumTx)} target="_blank" rel="noreferrer">on Concordium{v.stored?.auditSeq != null ? `, record ${v.stored.auditSeq}` : ""} ↗</a></>}
        </p>
      </header>

      <section className={`mt-8 rounded-2xl border bg-bg-1 overflow-hidden ${v.verdict === "DANGER" || v.verdict === "RUGGED" ? "border-red/50" : "border-line-2"}`}>
        <div className="grid md:grid-cols-[1fr_auto] gap-6 p-6 md:p-8">
          <div className="min-w-0">
            <div className={`display text-[clamp(44px,8vw,84px)] leading-none band-${v.verdict}`}>{WORD[v.verdict]}</div>
            {v.headline && <p className="mt-5 text-xl md:text-2xl font-semibold tracking-tight leading-snug max-w-[36ch]">{v.headline}</p>}
          </div>
          <dl className="grid grid-cols-3 md:grid-cols-1 gap-x-6 gap-y-4 md:text-right md:min-w-[150px]">
            <Metric k="Risk" v={<>{v.riskScore}<span className="text-fg-4 text-base">/100</span></>} />
            <Metric k="P(rug) in 24 h" v={p != null ? p.toFixed(2) : "—"} hint={p == null ? "sealed before calibration" : undefined} />
            <Metric k="Confidence" v={v.confidence.toFixed(2)} />
          </dl>
        </div>

        {outcomes.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-6 md:px-8 py-4 border-t border-line">
            <span className="text-sm text-fg-3 mr-1">What happened</span>
            {outcomes.map(o => {
              const hit = (v.riskScore >= 50) === o.rugged;
              return (
                <span key={o.horizon} className={`inline-flex items-center gap-2 h-8 px-3 rounded-full text-sm border ${o.void ? "border-line-2 text-fg-4" : o.rugged ? "border-red/40 bg-red/10 text-red" : "border-line-2 text-fg-2"}`}>
                  <span className="mono text-xs text-fg-4">{horizonLabel(o.horizon)}</span>
                  {o.void ? "not scored" : o.rugged ? "rugged" : "alive"}
                  {!o.void && <span className={hit ? "text-accent" : "text-red"} title={hit ? "the call was right" : "the call was wrong"}>{hit ? "✓" : "✗"}</span>}
                </span>
              );
            })}
          </div>
        )}

        {(v.topReasons.length > 0 || v.action) && (
          <div className="grid md:grid-cols-[1.4fr_1fr] gap-6 px-6 md:px-8 py-6 border-t border-line">
            {v.topReasons.length > 0 && (
              <div>
                <div className="label mb-3">Why</div>
                <ol className="space-y-3">
                  {v.topReasons.map((r, i) => <li key={i} className="flex gap-3 leading-relaxed"><span className="mono text-xs text-fg-4 pt-1">{i + 1}</span><span className="text-fg-2">{r}</span></li>)}
                </ol>
              </div>
            )}
            {v.action && (
              <div className="rounded-xl bg-bg-2 p-5 self-start">
                <div className="label mb-2">What to do</div>
                <p className="text-fg leading-relaxed">{v.action}</p>
              </div>
            )}
          </div>
        )}
      </section>

      {v.vetoes.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">{v.vetoes.map(x => <span key={x.code} className="inline-flex h-8 items-center rounded-full bg-red/10 border border-red/40 px-3 text-sm text-red" title={x.message}>Veto · {x.code.replace(/_/g, " ")}</span>)}</div>
      )}

      {/* ── The swarm ──────────────────────────────────────────── */}
      <section className="mt-14">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
          <h2 className="text-lg font-semibold">The swarm</h2>
          <span className="text-sm text-fg-4">{v.findings.length} agents · open a row for what it saw</span>
        </div>
        <FindingCards v={v} />
      </section>

      {/* ── Everything else, folded ────────────────────────────── */}
      <div className="mt-14 border-b border-line">
        <Disclosure title="Full reasoning" hint={v.decisive || "The judge's argument in full"}>
          <div className="grid gap-8 md:grid-cols-[1.5fr_1fr]">
            <div className="space-y-4 text-fg-2 leading-7">
              {v.decisive && <div><div className="label mb-1">Decisive fact</div><p className="text-fg">{v.decisive}</p></div>}
              {reasoning.map((para, i) => <p key={i}>{para}</p>)}
            </div>
            <div className="space-y-6">
              {v.cleanSignals.length > 0 && <List title="What is fine" items={v.cleanSignals} />}
              {v.whatWouldChange.length > 0 && <List title="Would change the verdict" items={v.whatWouldChange} />}
            </div>
          </div>
        </Disclosure>

        {(v.advocate || v.rebuttal || v.dissent) && (
          <Disclosure title="The other side" hint={v.advocate ? `An advocate argued for ${WORD[v.advocate.arguesFor]}; the judge answered` : "Dissent and the judge's answer"}>
            <div className="grid gap-4 md:grid-cols-2">
              {v.advocate && (
                <div className="rounded-xl border border-line-2 p-5">
                  <div className="label mb-2">Advocate · for {WORD[v.advocate.arguesFor]}</div>
                  <p className="text-fg leading-relaxed">{v.advocate.thesis}</p>
                  <ul className="mt-3 space-y-2 text-sm text-fg-2 leading-relaxed">{v.advocate.points.map((x, i) => <li key={i} className="flex gap-2"><span className="text-fg-4">–</span>{x}</li>)}</ul>
                  <p className="mt-3 text-sm text-fg-4"><span className="text-fg-3">Weakest link:</span> {v.advocate.weakestLink}</p>
                </div>
              )}
              <div className="rounded-xl border border-line-2 p-5 space-y-4">
                {v.rebuttal && <div><div className="label mb-2">Judge&apos;s answer</div><p className="text-fg-2 leading-relaxed">{v.rebuttal}</p></div>}
                {v.dissent && <div><div className="label mb-2">Dissent</div><p className="text-fg-2 leading-relaxed">{v.dissent}</p></div>}
              </div>
            </div>
          </Disclosure>
        )}

        <Disclosure title="Outcomes" hint="How the token turned out, graded at fixed horizons and anchored beside the record" meta={outcomes.length ? `${outcomes.length} graded` : "pending"}>
          <p className="text-sm text-fg-3 mb-4 max-w-3xl leading-relaxed">A rug is liquidity down more than 99%, no trades left, or a pool under 1% of market cap. Each grade is written next to the record on Concordium and never edited.</p>
          <OutcomeTable outcomes={outcomes} riskScore={v.riskScore} />
        </Disclosure>

        <Disclosure title="Evidence" hint="The on-chain numbers every agent worked from" meta={`${v.flags.length} flags`}>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-px bg-line rounded-xl overflow-hidden border border-line">
            <Stat k="Top-10 holders" v={`${v.evidence.holders.top10Pct}%`} sub={`${v.evidence.holders.count} holders`} />
            <Stat k="Snipers" v={`${v.evidence.snipers.boughtPct}%`} sub={`bought · hold ${v.evidence.snipers.holdingPct}%`} />
            <Stat k="Bundled" v={`${v.evidence.bundles.boughtPct}%`} sub={`${v.evidence.bundles.groups} groups · ${v.evidence.bundles.wallets} wallets`} />
            <Stat k="Linked wallets" v={`${v.evidence.linked.linkedPct}%`} sub={`to creator ${v.evidence.linked.linkedToCreatorPct}% · ${v.evidence.linked.checked} traced`} />
            {m && <><Stat k="Liquidity" v={usd(m.liquidityUsd)} /><Stat k="FDV" v={usd(m.fdvUsd)} /><Stat k="24 h volume" v={usd(m.volume24hUsd)} /><Stat k="Pools" v={String(m.pairs)} sub={m.topVenue ?? undefined} /></>}
          </dl>
          {v.evidence.linked.clusters.length > 0 && (
            <div className="mt-6">
              <div className="label mb-2">Funding clusters</div>
              {v.evidence.linked.clusters.map(c => (
                <div key={c.funder} className="flex flex-wrap items-center gap-2 py-2 border-t border-line first:border-0 text-sm">
                  <span className={c.viaCreator ? "text-red" : "text-fg"}>{c.viaCreator ? "Creator" : short(c.funder, 5)}</span><span className="text-fg-4">funded</span>
                  {c.wallets.map(w => <span key={w} className="mono text-xs text-fg-3 rounded-md bg-bg-2 px-2 py-0.5">{short(w, 4)}</span>)}
                  <span className="ml-auto mono">{c.pct}%</span>
                </div>
              ))}
            </div>
          )}
          {v.evidence.flows && v.evidence.flows.trails.length > 0 && <div className="mt-6"><MoneyFlow flows={v.evidence.flows} creator={v.evidence.creator?.address} limit={20} /></div>}
          {v.flags.length > 0 && <div className="mt-6 flex flex-wrap gap-2">{v.flags.map(f => <span key={f.code} className={`inline-flex h-7 items-center rounded-full px-3 text-xs border ${f.severity === "critical" ? "border-red/40 text-red" : "border-line-2 text-fg-3"}`} title={f.message}>{f.code.replace(/_/g, " ")}</span>)}</div>}
        </Disclosure>

        <Disclosure title="Wallet map" hint="Holders, snipers, funders and where the money went, around the token">
          <ConnectionGraph v={v} />
        </Disclosure>

        <Disclosure title="How the swarm agreed" hint="Weighted mean, spread, debate, and how much each agent counted" meta={`mean ${v.consensus.weightedScore} · spread ${v.consensus.spread}`}>
          <dl className="grid grid-cols-2 md:grid-cols-5 gap-px bg-line rounded-xl overflow-hidden border border-line">
            <Stat k="Weighted mean" v={String(v.consensus.weightedScore)} /><Stat k="Spread" v={String(v.consensus.spread)} /><Stat k="Suggested" v={WORD[v.consensus.suggestedBand]} /><Stat k="Debate rounds" v={String(v.consensus.debateRounds)} /><Stat k="Data complete" v={`${Math.round(v.consensus.completeness.score * 100)}%`} />
          </dl>
          <ul className="mt-4 space-y-1 text-sm text-fg-3">
            {v.judge.overridden.map((o, i) => <li key={i}>Rule override: {o}</li>)}
            {v.consensus.debated.length > 0 && <li>Debated: {v.consensus.debated.join(", ")}</li>}
            {v.consensus.completeness.missing.length > 0 && <li>Missing data: {v.consensus.completeness.missing.join("; ")}</li>}
            {v.consensus.failed.length > 0 && <li className="text-red">Failed: {v.consensus.failed.join(", ")}</li>}
          </ul>
          {v.scorecard.length > 0 && (
            <div className="mt-6 divide-y divide-line border-y border-line">
              {v.scorecard.map(s => {
                const f = v.findings.find(x => x.agent === s.agent);
                return (
                  <div key={s.agent} className="grid grid-cols-[120px_80px_1fr] gap-4 py-3 text-sm items-baseline">
                    <span className="text-fg">{f?.agentName ?? s.agent}</span>
                    <span className={WEIGHT[s.weight]}>{s.weight}</span>
                    <span className="text-fg-3 leading-relaxed">{s.why}</span>
                  </div>
                );
              })}
            </div>
          )}
        </Disclosure>

        <Disclosure title="Proof on Concordium" hint="Digest, chain record, post-quantum signature you can check in the browser">
          <dl className="divide-y divide-line border-y border-line text-sm">
            <Row k="Digest (sha256)" v={<span className="mono text-xs break-all">{v.attestation.digest}</span>} />
            <Row k="Chain record" v={v.attestation.concordiumTx ? <a className="mono text-xs break-all hover:text-accent" href={ccdscanTx(v.attestation.concordiumTx)} target="_blank" rel="noreferrer">{v.attestation.concordiumTx} ↗</a> : <span className="text-fg-4">anchor pending</span>} />
            <Row k="Observed" v={fmtTime(v.at)} />
            <Row k="Models" v={`${v.models.specialist} · ${v.models.judge} · ${v.models.engine}`} />
            <Row k="Timing" v={`agents ${(v.timing.agentsMs / 1000).toFixed(1)} s · judge ${(v.timing.judgeMs / 1000).toFixed(1)} s · total ${(v.timing.totalMs / 1000).toFixed(1)} s`} />
            {v.attestation.signature && <Row k={`Signature (${v.attestation.signature.alg})`} v={<span className="mono text-xs break-all">{short(v.attestation.signature.signature, 28)}</span>} />}
          </dl>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {v.attestation.signature && <VerifySignature verdict={{ mint: v.mint, verdict: v.verdict, riskScore: v.riskScore, at: v.at, attestation: { digest: v.attestation.digest } }} signature={v.attestation.signature} classical={v.attestation.classicalSignature ?? null} />}
            <Link href={`/?mint=${v.mint}&fresh=1&n=${v.at}`} className="pill pill-ghost">Re-run fresh</Link>
            <CopyButton text={JSON.stringify(raw, null, 2)} label="Copy record JSON" />
          </div>
        </Disclosure>

        {v.timeline.length > 0 && (
          <Disclosure title="Transcript" hint="Every event the swarm emitted during the run, with a replay" meta={`${v.timeline.length} events`}>
            <Transcript lines={v.timeline} />
          </Disclosure>
        )}
      </div>
    </div>
  );
}

function Metric({ k, v, hint }: { k: string; v: React.ReactNode; hint?: string }) {
  return <div><dt className="text-xs text-fg-4">{k}</dt><dd className="display-num text-3xl mt-1">{v}</dd>{hint && <div className="text-[11px] text-fg-4 mt-0.5">{hint}</div>}</div>;
}
function Stat({ k, v, sub }: { k: string; v: string; sub?: string | undefined }) {
  return <div className="bg-bg-1 p-4"><dt className="text-xs text-fg-4">{k}</dt><dd className="display-num text-xl mt-1">{v}</dd>{sub && <div className="text-xs text-fg-4 mt-1">{sub}</div>}</div>;
}
function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="grid sm:grid-cols-[180px_1fr] gap-1 sm:gap-4 py-3"><dt className="text-fg-4">{k}</dt><dd className="text-fg-2 min-w-0">{v}</dd></div>;
}
function List({ title, items }: { title: string; items: string[] }) {
  return <div><div className="label mb-2">{title}</div><ul className="space-y-2 text-sm text-fg-2 leading-relaxed">{items.map((x, i) => <li key={i} className="flex gap-2"><span className="text-fg-4">–</span>{x}</li>)}</ul></div>;
}
