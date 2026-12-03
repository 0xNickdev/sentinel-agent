import Link from "next/link";
import { serverApi, type VerdictSummary } from "@/lib/api";
import { HeroLedger, type LedgerCall } from "./HeroLedger";

const d = (s: number) => ({ animationDelay: `${s}s` });
const DAY = 86_400;

/** Every sealed call, oldest first: what the swarm said (the sealed probability) and how the token turned out a day later. */
async function ledger(): Promise<LedgerCall[] | null> {
  try {
    const r = await fetch(`${serverApi()}/verdicts?limit=240`, { next: { revalidate: 60 } });
    if (!r.ok) return null;
    const rows = (await r.json()) as VerdictSummary[];
    return rows.map(v => {
      const g = v.outcomes?.find(o => o.horizon === DAY);
      return {
        digest: v.digest, mint: v.mint, verdict: v.verdict, at: v.storedAt ?? v.at,
        p: v.probability ?? v.riskScore / 100,
        outcome: !g ? "pending" : g.void ? "void" : g.rugged ? "rugged" : "alive",
      } satisfies LedgerCall;
    }).sort((a, b) => a.at - b.at);
  } catch { return null; }
}

/**
 * The opener is the record itself: one mark per call Sentinel sealed on Concordium, as tall as the probability of a rug it
 * sealed, coloured by what happened. Nobody else can draw this page, and it costs a few hundred SVG rects, not a 3D scene.
 */
export async function Hero() {
  const calls = await ledger();
  const graded = calls?.filter(c => c.outcome === "rugged" || c.outcome === "alive") ?? [];
  const rugged = graded.filter(c => c.outcome === "rugged").length;
  return (
    <section className="relative min-h-[100svh] flex flex-col justify-end overflow-hidden bg-bg pt-24" aria-label="Sentinel">
      <div className="relative z-10 mx-auto w-full max-w-7xl px-4 sm:px-8">
        <p className="mono text-[11px] tracking-[0.14em] uppercase text-fg-4 opacity-0 animate-fade-in" style={d(0.1)}>
          Sentinel · rug oracle for trading agents · Concordium testnet
        </p>
        <h1 className="display mt-5 text-[clamp(2.2rem,5.2vw,4.5rem)] leading-[1.02] max-w-[16ch] opacity-0 animate-fade-up" style={d(0.2)}>
          Every call sealed before the outcome<span className="text-accent">.</span>
        </h1>
        <p className="mt-5 max-w-[56ch] text-fg-3 text-[clamp(1rem,1.5vw,1.2rem)] leading-relaxed opacity-0 animate-fade-up" style={d(0.4)}>
          Nine registered agents judge whether a Solana token is a rug. The probability is hashed on Concordium first, the market grades it a day later, and a paid SAFE that rugs is refunded. Below is every call so far.
        </p>
        <div className="mt-8 flex flex-wrap gap-3 opacity-0 animate-fade-up" style={d(0.55)}>
          <Link href="#check" className="btn-hero bg-accent text-[hsl(0_0%_4%)] hover:brightness-110">Check a token</Link>
          <Link href="/outcomes" className="btn-hero border border-line-2 text-fg hover:bg-bg-2">See the record</Link>
        </div>
      </div>

      <div className="relative z-10 mx-auto w-full max-w-7xl px-4 sm:px-8 mt-10 md:mt-12 pb-8 opacity-0 animate-fade-in" style={d(0.6)}>
        {calls?.length ? (
          <>
            <HeroLedger calls={calls} />
            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 mono text-[11px] text-fg-4">
              <span><span className="text-fg">{calls.length}</span> calls sealed</span>
              <span><span className="text-fg">{graded.length}</span> graded at 24 h</span>
              <span><span className="text-red">{rugged}</span> rugged · <span className="text-accent">{graded.length - rugged}</span> alive</span>
              <span className="ml-auto hidden md:inline">tall and red: the call came true · tall and green: it did not</span>
            </div>
          </>
        ) : (
          <div className="h-px bg-line" />
        )}
      </div>
    </section>
  );
}
