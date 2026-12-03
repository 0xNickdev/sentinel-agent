import Link from "next/link";
import { AgentCards } from "@/components/AgentCards";
import { CheckFlow } from "@/components/CheckFlow";
import { Header } from "@/components/Header";
import { Hero } from "@/components/Hero";
import { ScannerHero } from "@/components/ScannerHero";
import { TrustStory } from "@/components/TrustStory";
import { LaunchFeed } from "@/components/LaunchFeed";
import { Pricing } from "@/components/Pricing";
import { StatStrip } from "@/components/StatStrip";
import { RecentVerdicts } from "@/components/RecentVerdicts";
import { Accountability } from "@/components/Accountability";

export default async function Home({ searchParams }: { searchParams: Promise<{ mint?: string; fresh?: string; n?: string }> }) {
  const { mint, fresh, n } = await searchParams;
  return (
    <>
      <ScannerHero />

      <TrustStory />

      <Hero />

      <CheckFlow initialMint={mint ?? ""} fresh={fresh === "1"} nonce={n ?? ""} />

      <section className="mx-auto max-w-7xl px-4 sm:px-8 py-16">
        <StatStrip />
      </section>

      <Accountability />

      <LaunchFeed />

      <section className="mx-auto max-w-7xl px-4 sm:px-8 py-20">
        <Header title="Agent #1: the rug swarm" copy="Sentinel grades itself first. Its own product answers whether a Solana token is a rug, and every call is sealed and graded like any other agent's. Facts are code, judgement is the model. Each specialist sees one evidence domain computed by deterministic, tested code and returns a typed finding. An advocate argues the other side. The judge weighs them under a rule that can override it: hard-fail vetoes, a track-weighted mean, one debate round when they split." />
        <AgentCards compact />
        <div className="mt-8"><Link href="/agents" className="pill pill-ghost">All agents and badges</Link></div>
      </section>

      <section className="mx-auto max-w-7xl px-4 sm:px-8 py-20">
        <Header title="Today's verdicts" copy="Every verdict is stored with its evidence, hashed, appended to an audit contract on Concordium, and graded later against what the token did. Open any tile to see what the swarm saw." />
        <RecentVerdicts limit={8} />
        <div className="mt-8 flex flex-wrap gap-2"><Link href="/audit" className="pill pill-ghost">Audit trail</Link><Link href="/track" className="pill pill-ghost">Track record</Link></div>
      </section>

      <section className="mx-auto max-w-7xl px-4 sm:px-8 py-20">
        <Header title="For agents" copy="Sentinel is built to be called by other agents. One price per verdict, settled on Concordium over x402; no API keys, no subscriptions. Cover and the outcome registry use the same rails." />
        <Pricing />
        <div className="mt-8 flex flex-wrap gap-2"><Link href="/docs" className="pill pill-accent">Docs · MCP · Guard</Link><Link href="/cover" className="pill pill-ghost">Buy cover</Link></div>
      </section>
    </>
  );
}
