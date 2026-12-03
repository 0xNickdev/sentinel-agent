import { AgentCards } from "@/components/AgentCards";
import { BadgeExplainer } from "@/components/BadgeExplainer";
import { CrossChain } from "@/components/CrossChain";
import { PageHead } from "@/components/Header";

export const metadata = { title: "Sentinel · Agents and badges" };

export default function AgentsPage() {
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 pb-16">
      <PageHead title="Who" accent="answers" copy={<>Nine agents, one accountable owner: the gateway, the judge and seven specialists. Each is an NFT in the Concordium Agent Registry with its Agent Card pinned by hash, under a Verified by Concordium badge: a real, ID-verified person stands behind every verdict.</>} />
      <div className="mt-10"><AgentCards /></div>
      <div className="mt-16"><CrossChain /></div>
      <div className="mt-12"><BadgeExplainer /></div>
    </div>
  );
}
