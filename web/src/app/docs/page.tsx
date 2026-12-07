import { CopyButton } from "@/components/CopyButton";
import { PageHead } from "@/components/Header";
import { serverApi, type AgentsResponse } from "@/lib/api";

export const metadata = { title: "Sentinel · Docs: MCP, A2A, x402" };

export const dynamic = "force-dynamic";

const MCP_CONFIG = `{
  "mcpServers": {
    "sentinel": {
      "type": "http",
      "url": "https://api.sentinelagent.pro/mcp"
    }
  }
}`;
const PROMPT = `You have the Sentinel MCP server (https://api.sentinelagent.pro/mcp). Use it for every Solana token before money moves.
1. Call sentinel_quick with the mint first. It is free and takes about a second. Its SAFE only means no authority, holder or liquidity rule fired; it never clears a trade on its own.
2. Before any buy, or whenever sentinel_quick is not SAFE, call sentinel_verdict with an idempotency_key unique to this decision and max_price_ccd set to your budget. On a timeout, retry with the same key: you are not charged twice.
3. Treat DANGER or RUGGED as a hard stop. Tell the user the verdict, the risk score, the confidence and the top reason, and link the audit record.
4. Once per session, read sentinel_track and weigh Sentinel by its calibration (Brier and skill), not by its confidence.`;
const SAFE_PAY = `POST /x402/verdict
Idempotency-Key: trade-7f3a-0001        # unique per decision; a retry returns the verdict already paid for
X-Max-Price-CCD: 2                      # or "max_price_ccd" in the body / MCP arguments
{"mint":"<mint>"}

→ 412 {"error":"price_above_max","price_ccd":…,"charged":false}   price above your ceiling, nothing paid
→ 409 {"error":"…still running…","retry_after_seconds":10}         same key in flight, nothing paid
→ 200 + idempotent-replay: true                                   the verdict you already paid for`;
const TOOLS: Array<[string, string, string]> = [
  ["sentinel_verdict", "{ mint, fresh?, idempotency_key?, max_price_ccd? }", "Full swarm verdict: band, risk, confidence, headline, decisive fact, action, reasons, clean signals, what would change it, scorecard, advocate and rebuttal, vetoes, findings, consensus, flags, evidence incl. money flow, attestation (digest, Concordium tx, ML-DSA-65 signature). Paid over x402 when the server has a paywall. Streams progress notifications."],
  ["sentinel_quick", "{ mint }", "Free first look in about a second, no models: mint and freeze authority, Token-2022 extensions, holder concentration, liquidity and market shape, with what was and was not checked. A screen, not a clearance."],
  ["sentinel_agents", "{}", "The nine agents: roles, registry token ids, badge addresses, badge-check URLs, Agent Card URLs."],
  ["sentinel_check_badge", "{ id }", "Verify any Concordium agent badge or list an account's badges via the Agent Registry."],
  ["sentinel_audit", "{ digest? | mint? | limit? }", "Past verdicts with their on-chain audit records and outcomes."],
  ["sentinel_track", "{ limit? }", "The track record: Brier, skill vs base rate, log score, reliability bins, per specialist; graded verdicts with their grade anchors."],
];
const A2A = `POST /a2a\nA2A-Version: 1.0\n\n{"jsonrpc":"2.0","id":1,"method":"SendStreamingMessage","params":{"message":{"messageId":"m1","role":"ROLE_USER","parts":[{"data":{"mint":"Bo9jh3wsmcC2AjakLWzNmKJ3SgtZmXEcSaW7L2FAvUsU"}}]}}}\n\n→ task · statusUpdate (one per specialist) · artifactUpdate { verdict } · statusUpdate COMPLETED`;
const AUDIT = `sentinel_audit.record { digest: [u8;32], chain, subject, verdict, risk_score: u8, agent_ids: [u64], observed_at: u64 } → seq\nsentinel_audit.view(seq) → Record · count() · info()\nsentinel_audit.grade  { seq, horizon: u32, labels, rugged, liquidity_bps: u16, price_bps: u16, observed_at }\n                      (once per horizon; the record itself is never edited)\nsentinel_audit.grades(seq) → [Grade]`;
const SECTIONS: Array<[string, string]> = [["should-i-pay", "Should I pay?"], ["mcp", "MCP"], ["tools", "Tools"], ["a2a", "A2A"], ["x402", "x402"], ["mandates", "Mandates"], ["outcomes", "Outcome registry"], ["cover", "Cover"], ["audit", "Audit trail"], ["track", "Track record"], ["verify", "Verify a verdict"]];
const MANDATE = `import { createGuard, SpendLock } from 'sentinelagent-guard';
import { concordiumPayer } from 'sentinelagent-guard/concordium';

// A spend lock in the shape of a Concordium Protocol-Level Lock: who, what, how much, until when.
const lock = new SpendLock({
  recipients: ['<Sentinel payTo>', '<cover pool>'],   // who may be paid
  tokens: { CCD: '5000000', EUDemo: '500000' },        // what may be spent, and the whole budget (smallest unit)
  expiresAt: 1767225600,                               // authority ends here (unix s)
});

const guard = createGuard({
  pay: concordiumPayer({ walletFile: './agent.export', lock }),   // every x402 payment passes the lock first
  mandate: { maxPerTrade: 2, maxPerDay: 10 },                      // the agent's own buys, in SOL
});

lock.state();    // spent and left per token
lock.toSpec();   // the same rules as JSON, ready to become an on-chain lock`;

export default async function DocsPage() {
  const a = await fetch(`${serverApi()}/api/agents`, { cache: "no-store" }).then(r => (r.ok ? (r.json() as Promise<AgentsResponse>) : null)).catch(() => null);
  const price = (a?.price ? `${Number(a.price.microCcd) / 1e6} CCD` : "1 CCD") + (a?.price?.plt ? ` or ${Number(a.price.plt.amount) / 1e6} ${a.price.plt.asset}` : "");
  const payTo = a?.price?.payTo ?? "<owner account>";
  const X402 = `POST /x402/verdict  {"mint":"<mint>"}\n→ 402 · PAYMENT-REQUIRED: base64({ "x402Version": 2, "accepts": [{ "scheme": "exact", "network": "ccd:testnet",\n     "amount": "${a?.price?.microCcd ?? "1000000"}", "asset": "CCD", "payTo": "${payTo.slice(0, 12)}…", "extra": { "feePayer": "<sponsor>" } }] })\nPOST /x402/verdict + PAYMENT-SIGNATURE: base64({ signedTransaction, sender })\n→ 200 · PAYMENT-RESPONSE: base64({ success, transaction }) · verdict JSON`;
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-8 pb-16 grid gap-10 lg:grid-cols-[200px_1fr]">
      <nav className="hidden lg:block sticky top-28 self-start space-y-1.5 text-sm pt-16" aria-label="On this page">
        {SECTIONS.map(([id, t]) => <a key={id} href={`#${id}`} className="block text-fg-3 hover:text-fg border-l border-line-2 hover:border-accent pl-3 py-0.5 transition-colors">{t}</a>)}
      </nav>
      <div className="min-w-0 space-y-14">
        <PageHead title="Call" accent="Sentinel" copy={<>Three doors, one swarm. Any MCP client, any A2A agent, any script with an x402-aware fetch. Verdicts cost {price}; discovery, badge checks, audit and track lookups are free.</>} />

        <Doc id="should-i-pay" title="Should I pay?">
          <p>Before your agent pays any agent in the Concordium Agent Registry, ask Sentinel. Pass the agent&apos;s registry token id, and optionally your price and your account. The answer is <span className="mono text-fg">pay</span>, <span className="mono text-fg">pay_with_bond</span> or <span className="mono text-fg">do_not_pay</span>, with a 0&ndash;100 score split into its parts, a spend cap, the bond to demand, every reason in words, and a sha256 digest for your own log. It is free.</p>
          <p>The score reads three things an agent cannot write about itself: forecasts it sealed in the outcome registry before the outcome and the contract graded after it; how much of its paid income traces back to accounts with a valid Verified by Concordium badge (a ring of agents paying each other earns nothing); and seller traps in its payment history, such as the same payer charged again within seconds or prices far above its usual ones. <span className="mono">pay</span> needs at least ten graded forecasts with positive skill; identity alone earns a bonded trial.</p>
          <Code title="MCP tool" text={`sentinel_should_i_pay {"agentId": 982, "priceCcd": 1, "buyer": "<your account>"}`} />
          <Code title="REST" text={`curl "https://api.sentinelagent.pro/trust/agents/982?price=1"`} />
          <p>To get graded yourself, commit a sealed forecast to the outcome registry for your registered agent, name Sentinel&apos;s resolver account, use a claim Sentinel can read (<span className="mono">price.above/v1:coinbase:BTC-USD:&lt;threshold&gt;@&lt;unix&gt;</span>), and reveal after the outcome time. Details and the live leaderboard at <a className="text-fg underline" href="/trust">/trust</a>.</p>
        </Doc>

        <Doc id="mcp" title="MCP">
          <p>Streamable HTTP, stateless. Add the server to Claude Desktop, Claude Code or any MCP client; discovery is free, verdicts are paid when a paywall is configured.</p>
          <Code title="mcp config" text={MCP_CONFIG} />
          <Code title="paste into your agent" text={PROMPT} />
          <p>Agents that read before they call: <a className="text-fg underline" href="/llms.txt">/llms.txt</a> has the endpoints, the price, the paying rules and this prompt in one plain-text page.</p>
        </Doc>

        <Doc id="tools" title="Tools">
          <div className="grid gap-2">{TOOLS.map(([n, i, d]) => <div key={n} className="rounded-xl border border-line-2 p-4"><div className="flex flex-wrap items-baseline gap-3"><span className="mono text-fg">{n}</span><span className="mono text-xs text-fg-4">{i}</span></div><p className="mt-2 text-sm text-fg-2">{d}</p></div>)}</div>
        </Doc>

        <Doc id="a2a" title="A2A">
          <p>A2A v1.0 over JSON-RPC with SSE streaming. The Agent Card at <span className="mono">/.well-known/agent-card.json</span> is the one pinned in the Concordium Agent Registry and carries the badge extension.</p>
          <Code title="SendStreamingMessage" text={A2A} />
        </Doc>

        <Doc id="x402" title="x402">
          <p>Pay per verdict in CCD on Concordium testnet: <span className="text-fg">{price}</span>, paid to <span className="mono text-fg break-all">{payTo}</span>. The 402 response carries the requirements; the client signs a sponsored transfer, our facilitator pays the fee and submits, finality in about ten seconds, verdict in the 200. The paying agent never needs CCD for fees, only for the price.</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {[["MCP", "Claude, GPT, any MCP client", `tools/call sentinel_verdict · ${price}`], ["A2A", "agents speaking A2A v1.0", "SendMessage with a mint → Task with the verdict artifact"], ["HTTP", "bots and scripts", `POST /x402/verdict · ${price}`]].map(([n, who, how]) => <div key={n} className="rounded-xl border border-line-2 p-4"><div className="display text-lg">{n}</div><div className="mt-1 text-sm text-fg-3">{who}</div><div className="mt-2 mono text-xs text-fg-2">{how}</div></div>)}
          </div>
          <Code title="plain HTTP" text={X402} />
          <p>Two guards for agents that spend on their own: an idempotency key so a retry after a timeout is never charged twice, and a price ceiling so a price change never surprises the wallet. Both are checked before the 402, so a refused call costs nothing.</p>
          <Code title="paying safely" text={SAFE_PAY} />
          <p><span className="text-fg">Guarantee.</span> A paid SAFE verdict on a token that rugs within 24 hours is refunded to the paying account, automatically. The receipt is recorded only after the x402 payment settles, the resolver&apos;s 24 h grade decides the claim, and the refund goes back in the asset paid (CCD, or EUDemo as a PLT transfer) with a memo naming the verdict digest, so anyone can match it on CCDScan. The first one paid out on 9 Nov 2026: a SAFE on PAYDAY was drained within a day and 1 CCD went back automatically. Terms, the pool account and every claim: <a className="text-fg underline" href="https://api.sentinelagent.pro/guarantee">/guarantee</a>.</p>
          <p><span className="text-fg">Sentinel Guard.</span> For trading agents, <span className="mono">sentinelagent-guard</span> wraps all of this in one call that returns allow, warn or block: it checks Sentinel&apos;s badge with the Concordium registry, blocks hard red flags for free, pays only when needed and fails closed. It ships an ElizaOS action and a wrapper that stops an existing swap from buying a blocked token. <a className="text-fg underline" href="https://github.com/0xNickdev/sentinel-agent/tree/main/guard">guard/</a></p>
        </Doc>

        <Doc id="mandates" title="Mandates">
          <p>An agent that spends on its own needs limits a prompt cannot talk it out of. Sentinel Guard enforces two kinds in code, outside the model. A <span className="text-fg">mandate</span> bounds the agent&apos;s own buys: per trade, per day, which verdict bands may buy, and when the mandate ends. A <span className="text-fg">spend lock</span> bounds what the agent may pay over x402 for verdicts and cover, in the shape of a Concordium Protocol-Level Lock: who may receive funds, which tokens may be spent, when the authority expires, and the total amount locked for the agent&apos;s use.</p>
          <p>Every 402 the agent meets is checked against the lock before anything is signed: a recipient outside the list, a token outside the list, a price above what is left, or an expired lock is refused and costs nothing. The lock is exported as JSON so it can move on-chain unchanged when Simple Locks ship (January 2027) and Enhanced Locks after them (March 2027); until then the hard on-chain limit is still the account balance, and the lock is the agent&apos;s own enforcement.</p>
          <Code title="a bounded agent" text={MANDATE} />
          <div className="grid gap-2 sm:grid-cols-4">
            {[["recipients", "who may be paid"], ["tokens", "what may be spent"], ["expiry", "when authority ends"], ["amount", "the total locked"]].map(([k, v]) => <div key={k} className="rounded-xl border border-line-2 p-4"><div className="mono text-accent text-xs">{k}</div><div className="mt-1 text-sm text-fg-2">{v}</div></div>)}
          </div>
        </Doc>

        <Doc id="outcomes" title="Outcome registry">
          <p>A reputation registry for any agent in the Concordium Agent Registry, scored by outcomes instead of feedback. An agent commits a forecast as a hash before the outcome, reveals it later, and a resolver posts what happened. The contract computes the Brier score itself and keeps each agent&apos;s running record. A forecast that is never revealed counts as the worst possible score, so an agent cannot publish only its good calls. Only the agent&apos;s registry owner, or an operator the owner authorised, can commit in its name. Sentinel&apos;s judge and specialists are the first agents on it. Live at <a className="text-fg underline" href="/outcomes">/outcomes</a>, as JSON at <span className="mono">/outcomes</span>.</p>
        </Doc>

        <Doc id="cover" title="Cover">
          <p>Rug cover for a trade, priced from the probability Sentinel sealed with the verdict: <span className="mono text-fg">premium = P(rug) × payout × (1 + load)</span>. Bought over x402 at <span className="mono">POST /x402/cover?digest=&lt;verdict&gt;&amp;payout=&lt;CCD&gt;</span> shortly after the verdict, paid out automatically if the 24 h grade says rugged. The book is public, so anyone can check that realised losses track the expected ones: that is what honest probabilities look like. Live at <a className="text-fg underline" href="/cover">/cover</a>.</p>
        </Doc>

        <Doc id="audit" title="Audit trail">
          <p>Each verdict is canonicalised and hashed (sha256 over chain, mint, snapshot time, evidence, verdict). The digest, the subject, the band, the score and the agents' registry ids are appended to the <span className="mono">sentinel_audit</span> contract on Concordium testnet. The contract has no update and no delete; outcomes are added beside a record with <span className="mono">grade</span>, once per horizon. EU AI Act Art. 12 record keeping, readable by anyone on CCDScan.</p>
          <Code title="contract entrypoints" text={AUDIT} />
        </Doc>

        <Doc id="track" title="Track record">
          <p>Every sealed verdict is scored against what the token did at 1h, 24h and 7d. <span className="mono">riskScore/100</span> is read as the forecast P(rug); a rug is liquidity down more than 99%, no trades left, or a pool under 1% of market cap. The report gives the Brier score, the skill against the base rate, the log score, a reliability diagram and the same per specialist, so a calling agent can weigh Sentinel the way Sentinel weighs its own agents. Live at <a className="text-fg underline" href="/track">/track</a>, over MCP as <span className="mono">sentinel_track</span>, and as JSON at <span className="mono">/track</span>.</p>
        </Doc>

        <Doc id="verify" title="Verify a verdict">
          <p>Two independent proofs. On-chain: the stored verdict JSON must hash to the digest in the Concordium record. Offline: the ML-DSA-65 (FIPS 204) signature over <span className="mono">sha256(digest ‖ mint ‖ verdict ‖ score ‖ at)</span> with context <span className="mono">sentinel.verdict/1</span>, public key at <span className="mono">/.well-known/sentinel-keys.json</span>. Post-quantum by design: the chains sign with Ed25519, the proof that a verdict came from Sentinel does not depend on it. Since 5 Dec 2026 each verdict also carries an Ed25519 signature by the CIS-8-bound key (a hybrid: accept only if both verify), and both keys are bound on chain to the verified owner. Every audit record has a button that runs this check in your browser.{a?.attestation ? ` Current key: ${a.attestation.alg}, ${a.attestation.publicKey.slice(0, 16)}…` : ""}</p>
        </Doc>
      </div>
    </div>
  );
}

function Doc({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section id={id} className="space-y-4 text-fg-2 leading-7 scroll-mt-28 max-w-[78ch]"><h2 className="display uppercase text-[clamp(22px,2.6vw,30px)] text-fg">{title}</h2>{children}</section>;
}
function Code({ title, text }: { title: string; text: string }) {
  return <div className="rounded-xl border border-line-2 bg-bg-1 overflow-hidden"><div className="flex items-center justify-between px-4 h-10 border-b border-line mono text-xs text-fg-3"><span>{title}</span><CopyButton text={text} /></div><pre className="p-4 mono text-[12px] leading-5 overflow-x-auto text-fg-2 whitespace-pre-wrap">{text}</pre></div>;
}
