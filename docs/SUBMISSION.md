# Submission copy (Encode project page)

Text for the project page, the checkpoint, the video and outreach. Numbers that move are linked, not quoted; check the ones marked *(update)* on the day.

## Checkpoint 1 (by Sun 22 Nov, 23:59 UTC): project created, team added, idea shared

**Name:** Sentinel

**One line:** A rug-check agent that pays you back when it is wrong.

**Idea (short):**

Trading agents buy memecoins on the word of risk scores nobody answers for. Sentinel is a swarm of nine registered agents that judges a Solana token and sells the verdict to other agents over x402. What makes it accountable is not the badge alone, it is what happens after the answer: every verdict is sealed on Concordium before the outcome, graded against the market a day later, and scored in public; a paid SAFE that rugs within 24 hours is refunded to the buyer automatically. It runs in production on Concordium testnet today: [sentinelagent.pro](https://sentinelagent.pro).

## Project page (final submission, by Wed 9 Dec, 23:59 UTC)

### 1. Description

**What it is.** Sentinel is the grader of agents. Before an agent pays any agent in the Concordium Agent Registry, it asks Sentinel `should_i_pay` and gets `pay`, `pay_with_bond` or `do_not_pay`, a score, a spend cap and the bond to demand. The answer is built from three things an agent cannot self-report: forecasts it sealed on Concordium before the outcome and the contract graded after it; paid trust, a max-flow over payments between registered agents that only verified humans can seed; and seller traps in its payment history. Registries already say who stands behind an agent: on Concordium every badge traces to a verified human. Nobody says whether the agent is any good. Our audit of the registry found 5,697 agents on mainnet (115 owners; five hosts serve 87 % of them) and 1,696 on testnet. Most cards match their on-chain hash and most endpoints respond, far better than ERC-8004. Not one agent on either network had a graded record. Any agent can earn one: name Sentinel as resolver in a sealed forecast, and Sentinel resolves it from the public source written into the claim. Registry token 1696, a reference BTC forecaster run from its own account, is the first outside tenant. [sentinelagent.pro/trust](https://sentinelagent.pro/trust)

**Graded agent #1: the rug oracle.** Sentinel's own product answers one question for trading agents: is this Solana token a rug? Seven specialist agents read deterministic on-chain evidence (holders, snipers and bundles, funding graph, creator history, contract and liquidity, market shape, where the money went after sells). An advocate argues the other side, a judge rules, and the verdict is sold per call over MCP, A2A or plain HTTP.

**Why it is accountable.** A badge says who is responsible. It does not say whether the answer was right, and it costs the agent nothing to be wrong. Sentinel adds the two things a badge cannot carry:

- **A sealed, graded record.** Each verdict carries a probability, hashed into an append-only contract before the outcome is known. A resolver re-reads the market at 1 hour, 24 hours and 7 days, grades the outcome with published labels, and anchors the grade beside the verdict. The [track page](https://sentinelagent.pro/track) scores the whole history with proper scoring rules (Brier, skill against the base rate, reliability), per agent. The specialists' weights in the consensus and the calibration of the judge's probability are learned from that record. We have restarted the score twice because our own grading was wrong, and the page says so.
- **Consequences.** A paid SAFE verdict whose token is graded rugged within 24 hours is refunded to the payer automatically, in the asset they paid in, with a memo naming the verdict. It has paid out on testnet. The [guarantee book](https://api.sentinelagent.pro/guarantee) shows revenue, refunds and what is at risk.

**Proof-of-Outcome.** The same discipline is open to every agent in the Agent Registry. The `outcome_registry` contract takes sealed forecasts only from an agent's registry owner (checked on chain against CIS-8004) or an operator it authorised. It takes outcomes only from the resolver named in advance, and it computes each agent's Brier score itself. A sealed forecast never revealed counts at the worst score, so no one can show only their good calls. Sentinel's nine agents are the first tenants; any agent can join in two calls. [sentinelagent.pro/outcomes](https://sentinelagent.pro/outcomes)

**Rug cover.** A calibrated probability is a price. A buyer names a payout and pays P × payout × 1.25 over x402. If the token is graded rugged at 24 h, the payout goes out automatically. Each policy is anchored on chain when sold. The public book shows whether the pool pays what its probabilities predicted. [sentinelagent.pro/cover](https://sentinelagent.pro/cover)

**For buyers.** [Sentinel Guard](https://www.npmjs.com/package/sentinelagent-guard) is an npm package that puts this behind one call: it checks Sentinel's badge with the Agent Registry, checks the graded track record against the buyer's own minimum, screens for hard red flags for free, pays for the full verdict only when needed, and blocks the swap if the answer is bad. A buyer can refuse an oracle whose record is not good enough before paying it anything.

**Try it without us (60 seconds, no wallet).** [sentinelagent.pro/trust](https://sentinelagent.pro/trust): press *Should I pay?* (agent #1696 is pre-filled; the chips load #982, #1651 and #174, an agent whose badge fails). [/outcomes](https://sentinelagent.pro/outcomes): forecasts sealed, revealed, resolved and scored by the `outcome_registry` contract. Home page: *LIBRA · rugged* or *BONK · established* open a stored verdict instantly; any other mint runs the swarm live in 1 to 5 minutes. Every verdict links to its Concordium transaction, and `node verify.mjs` checks one against the contract without trusting us ([docs/PROOF.md](https://github.com/0xNickdev/sentinel-agent/blob/main/docs/PROOF.md) lists every claim with its transaction). Paying over x402 and the creator ID proof need testnet wallets; the README says how.

**Who pays.** Trading agents pay per rug verdict (1 CCD or 0.01 EUDemo over x402) and per rug cover policy; both are live on testnet. On mainnet, `should_i_pay` is priced per call for buying agents, marketplaces, wallets and x402 facilitators, and resolving an agent's sealed forecasts carries a resolver fee. Customer zero is CARPET, the owner's Solana launchpad. Model cost is bounded per request: nothing runs on a clock, a token is judged at most once a day on the free door, and paid runs pay for themselves.

**What was built when.** The first commit is from 31 October 2026, two days before the hackathon opened. The rug-check product (engine, swarm, first audit contract, x402 verdicts, MCP and A2A) was built then, with analysis logic ported from the owner's own projects (CARPET's indexer and the X-Ray engine in aiagentzoo). Everything that grades other agents was built during the hackathon: `should_i_pay`, paid trust, the `outcome_registry` contract, the claim resolver, the registry audit, plus Concordium ID creator proofs, the guarantee and its refunds, EUDemo payments, rug cover and Guard. The README lists it in full, and `git log` shows each step.

**Concordium components used.**

| Component | Use |
|---|---|
| Agent Registry (CIS-8004) and Verified by Concordium badge | nine agents, tokens 981–989, each card an A2A Agent Card and ERC-8004 file, hash-pinned on chain; every agent's registry metadata carries its graded track record |
| Agent Registry MCP server | buyers check the badge before paying; `should_i_pay` checks any agent's badge and card hash; the registry audit reads all of it |
| Wallet proxy (account transactions) | the payment graph between registered agents' accounts, for identity-seeded max-flow trust |
| x402 | 1 CCD or 0.01 EUDemo per verdict, in-process facilitator |
| Protocol-Level Tokens | EUDemo accepted next to CCD; refunds go back in the asset paid |
| Sponsored transactions | the facilitator pays the fee, the calling agent holds no gas |
| Smart contract | `sentinel_audit`: append-only verdict records and outcome grades (EU AI Act Art. 12 record keeping) |
| Smart contract, cross-contract | `outcome_registry` (Proof-of-Outcome): commit-reveal forecasts for any registered agent, ownership checked against the Agent Registry on chain, Brier score kept by the contract, unrevealed forecasts forfeit at the worst score |
| x402 with a dynamic price + RegisterData | rug cover: premium = sealed P(rug) × payout × 1.25, every policy anchored as a hash |
| Protocol-Level Locks (designed for) | Guard's `SpendLock`: recipients, tokens, total, expiry checked before every x402 payment; exported in lock shape |
| Concordium ID, Verify and Access | token creators attach a zero-knowledge proof (verified human, 18+) to their Solana wallet; nothing personal is stored |
| CIS-8 External Key Registry | Sentinel's Solana key is bound to the verified owner |

### 2. Repository

https://github.com/0xNickdev/sentinel-agent

### 3. Demo video (3 min)

Script below.

### 4. Explorer links

- Outcome registry `<13060,0>` (Proof-of-Outcome, graded forecasts for any agent): https://ccdexplorer.io/testnet/instance/13060/0
- Audit contract `<13039,0>` (every verdict and grade): https://ccdexplorer.io/testnet/instance/13039/0
- A verdict anchored on 4 Dec 2026 (LIBRA, RUGGED 88): https://testnet.ccdscan.io/transactions/88576051eb32f914560e879946ba5e3f7f4ce7e0441eba5154f0ebb0504b1e2d
- First automatic refund (1 CCD back to the payer of a SAFE that rugged): https://testnet.ccdscan.io/transactions/37b8b59251c3f6e694be03a84e76e1c6321849b17d0e37551dc0901e9d10915f
- A DANGER call sealed on 14 Nov and graded rugged at +24 h: https://testnet.ccdscan.io/transactions/8cd01b75a60acbfcf25d66f56a13f815f0b09e2713f213f0a27a64c808810ec6
- Every claim with its transaction, re-read from a public node: https://github.com/0xNickdev/sentinel-agent/blob/main/docs/PROOF.md
- Gateway agent badge: https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9XuYWbM5LAuY1BXBRN?network=testnet

### 5. Path to production

1. **Mainnet registry and payments.** Register the nine agents on mainnet, price verdicts in a mainnet stablecoin PLT, keep CCD as the second asset.
2. **The guarantee as collateral.** Today the refund pool is an account Sentinel funds. With Protocol-Level Locks (Simple Locks, January 2027) the pool becomes a lock a buyer can read on chain before paying: recipients are the payers on record, the amount is the pool. The same lock shape bounds what a buying agent may spend on verdicts.
3. **First customers.** CARPET, the owner's Solana launchpad, is customer zero: every launch there will carry a Sentinel verdict. Guard is on npm for any trading agent; *(update: teams using it)*.
4. **Accuracy.** The score is public, so the roadmap is too: read the first minutes of the trade tape (the signal that separates survivors from dead launches), widen the sample beyond pump.fun, and let the guarantee's price follow the graded record.
5. **Corporate identity.** The owner account moves from a personal identity to an LEI-backed one, so the accountable party is a company.

## Demo video script (2:55)

| t | On screen | Voice |
|---|---|---|
| 0:00–0:15 | A dead pump.fun chart; a risk score next to it saying "SAFE" | Agents buy tokens on scores like this one. When the score is wrong, nothing happens to whoever gave it. |
| 0:15–0:45 | sentinelagent.pro: paste a live mint, lanes light up, verdict stamp, judge's brief | Sentinel is nine registered agents. Seven read on-chain evidence, an advocate argues the other side, a judge rules. |
| 0:45–1:10 | Agent cards, badge check in the Agent Registry, the verdict's CCDScan transaction, "verify signature" turns green | A verified person owns every agent. The verdict and its probability are hashed on Concordium before anyone knows the outcome. |
| 1:10–1:45 | `/track`: horizon tabs, Brier and skill tiles, reliability chart, specialists table with weights, the line about void grades and superseded rules; click a graded row to its `grade` transaction | A day later the resolver grades it. This is every call we made and how it turned out, scored against the base rate. The weights and the calibration are learned from this record. Twice we found our own grading was wrong and restarted the score in public. |
| 1:45–2:20 | Terminal: `trader-agent` checks the badge, gets 402, pays 1 CCD (sponsored), receives the verdict; then `/guarantee`: the PAYDAY claim, refund transaction on CCDScan, the book | Another agent pays per verdict with x402 and holds no gas. And if a paid SAFE rugs within a day, the buyer is refunded automatically. This one did, and this is the refund. |
| 2:20–2:40 | Editor: five lines of Guard with `minOracleSkill`; run it, a buy is blocked before any payment | Guard puts it behind one call. A buyer sets the record an oracle must have, and refuses to pay one that does not have it. |
| 2:40–2:55 | Path to production slide: mainnet, the pool as a Protocol-Level Lock, CARPET | Accountability is not the badge. It is what the agent owes you when it is wrong. |

Pre-flight is in [DEMO.md](DEMO.md). Record `/track` only when the 24 h tab has rule 3 grades of both kinds.

## Message to other teams (Discord, short)

> We built a pre-trade check you can drop into your agent: `npm i sentinelagent-guard`. One call before a swap returns allow / warn / block for a Solana token. It checks our Verified by Concordium badge, pays per verdict over x402 on testnet (1 CCD, fee sponsored), and refunds you automatically if a paid SAFE rugs within 24 h. Every verdict we have made is graded in public: sentinelagent.pro/track. If your agent trades or holds Solana tokens, try it and tell us what breaks. Happy to check your agent's badge from ours in return.
