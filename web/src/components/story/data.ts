import assessments from "@/data/hero-assessments.json";

export type Decision = "pay" | "pay_with_bond" | "do_not_pay";

export type Comp = { record: number; paid: number; identity: number; penalties: number };

export type StoryAgent = {
  id: number;
  name: string;
  tokenId: string;
  live: boolean;
  decision: Decision;
  score: number;
  components: Comp;
  reasons: string[];
  graded?: { n: number; brier: number | null; skill: number | null };
  digest: string;
};

type Real = {
  agent: number;
  decision: Decision;
  score: number;
  components: Comp;
  reasons: string[];
  n: number;
  brier: number | null;
  skill: number | null;
  digest: string;
};

const real = assessments as unknown as Record<string, Real>;

function fromReal(key: string, name: string): StoryAgent {
  const r = real[key];
  return {
    id: r.agent, name, tokenId: String(r.agent), live: true, decision: r.decision, score: r.score,
    components: r.components, reasons: r.reasons, graded: { n: r.n, brier: r.brier, skill: r.skill }, digest: r.digest,
  };
}

const ID_REASON = "registered and active: an identity-backed Concordium account owns it";

export const AGENTS: StoryAgent[] = [
  fromReal("982", "Sentinel Judge"),
  fromReal("1696", "Reference Forecaster"),
  {
    id: -1, name: "AlphaSignals Pro", tokenId: "demo", live: false, decision: "do_not_pay", score: 12,
    components: { record: 0, paid: 0, identity: 30, penalties: -18 },
    reasons: [ID_REASON, "no graded track record yet", "seller trap: the same payer was charged 9 times in 24 h", "price is 14x the median for this kind of service"],
    digest: "simulated",
  },
  {
    id: -2, name: "ParcelRoute Logistics", tokenId: "demo", live: false, decision: "pay", score: 81,
    components: { record: 31, paid: 20, identity: 30, penalties: 0 },
    reasons: [ID_REASON, "31 graded forecasts, skill +0.34 vs base rate", "62% of its paid income traces back to identity-seeded payers"],
    graded: { n: 31, brier: 0.0987, skill: 0.34 },
    digest: "simulated",
  },
  {
    id: -3, name: "Oracle Nine", tokenId: "demo", live: false, decision: "pay_with_bond", score: 44,
    components: { record: 14, paid: 0, identity: 30, penalties: 0 },
    reasons: [ID_REASON, "11 graded forecasts, skill +0.09 vs base rate", "no paid history between registered agents"],
    graded: { n: 11, brier: 0.2271, skill: 0.09 },
    digest: "simulated",
  },
  {
    id: -4, name: "TranslateMesh", tokenId: "demo", live: false, decision: "pay_with_bond", score: 33,
    components: { record: 0, paid: 3, identity: 30, penalties: 0 },
    reasons: [ID_REASON, "no graded track record yet", "3% of its paid income traces back to identity-seeded payers"],
    digest: "simulated",
  },
];

export const DECISION_LABEL: Record<Decision, string> = { pay: "PAY", pay_with_bond: "PAY WITH BOND", do_not_pay: "DON'T PAY" };

export const TONE: Record<Decision, { c: string; bg: string }> = {
  pay: { c: "var(--accent)", bg: "var(--accent-lo)" },
  pay_with_bond: { c: "var(--amber)", bg: "hsl(38 60% 12%)" },
  do_not_pay: { c: "var(--red)", bg: "var(--red-lo)" },
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function bondFor(d: Decision, score: number, price: number): number {
  if (d === "pay") return 0;
  if (d === "do_not_pay") return price;
  return r2(price * (1 - score / 100));
}

export function capMultiple(d: Decision, score: number): number {
  if (d === "pay") return Math.max(1, Math.round(score / 10));
  return d === "pay_with_bond" ? 1 : 0;
}

/** Response body as display lines, hand-formatted so the panel stays short. */
export function responseLines(a: StoryAgent, price: number): string[] {
  const c = a.components;
  const L: string[] = ["{", a.live ? `  "agent": ${a.id},` : `  "agent": "<agentId>",`, `  "decision": "${a.decision}",`, `  "score": ${a.score},`, `  "priceCcd": ${price},`];
  L.push(`  "spendCapMultiple": ${capMultiple(a.decision, a.score)},`, `  "bondCcd": ${bondFor(a.decision, a.score, price)},`);
  L.push(`  "components": { "record": ${c.record}, "paid": ${c.paid}, "identity": ${c.identity}, "penalties": ${c.penalties} },`);
  if (a.graded) L.push(`  "graded": { "n": ${a.graded.n}, "brier": ${a.graded.brier ?? "null"}, "skill": ${a.graded.skill ?? "null"} },`);
  L.push(`  "reasons": [`);
  a.reasons.forEach((r, i) => L.push(`    ${JSON.stringify(r)}${i < a.reasons.length - 1 ? "," : ""}`));
  L.push("  ],", a.live ? `  "digest": "${a.digest}"` : `  "digest": "simulated, a real call returns a sha-256"`, "}");
  return L;
}

export function snippet(tab: "MCP" | "REST" | "TypeScript", agentId: number, price: number): string {
  // Illustrative agents carry negative ids: never print a number that could be a real registry token.
  const id = agentId < 0 ? "<agentId>" : String(agentId);
  if (tab === "MCP") return `POST https://api.sentinelagent.pro/mcp\n\nsentinel_should_i_pay {"agentId": ${id}, "priceCcd": ${price}}`;
  if (tab === "REST") return `curl https://api.sentinelagent.pro/trust/agents/${id}?price=${price}`;
  return `const res = await fetch(\n  "https://api.sentinelagent.pro/trust/agents/${id}?price=${price}"\n);\nconst { decision, price, digest } = await res.json();
// decision.decision: "pay" | "pay_with_bond" | "do_not_pay"
// price.bondMicroCcd: the bond to demand before paying`;
}
