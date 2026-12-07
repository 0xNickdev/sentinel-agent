# Proof: what happened on chain

Each row is a real Concordium testnet transaction made by the running service, not by a test script. Every one was read again on 4 Dec 2026 (the key binding on 5 Dec) from the public node `grpc.testnet.concordium.com:20000` (`getBlockItemStatus`): finalized and successful. Times are block times (UTC).

To check a verdict yourself, without trusting this page or our API, see [Check it yourself](#check-it-yourself).

## Verdicts are sealed before the outcome, then graded

The audit contract [`sentinel_audit <13039,0>`](https://ccdexplorer.io/testnet/instance/13039/0) is append-only. A verdict is recorded once, a grade is added at +1 h, +24 h and +7 d, and nothing is ever edited.

| Claim | Transaction | The chain shows | The chain does not show |
|---|---|---|---|
| LIBRA judged **RUGGED 88** and sealed, 4 Dec 01:26. | [`88576051…`](https://testnet.ccdscan.io/transactions/88576051eb32f914560e879946ba5e3f7f4ce7e0441eba5154f0ebb0504b1e2d) | An update of `<13039,0>` holding digest `7da10449…`, the mint, the verdict and the risk score. | The evidence and the reasoning: they are published at [`/verdicts/7da10449…`](https://api.sentinelagent.pro/verdicts/7da10449d188367f8810ca34d1c2c941d97374694e881e46d3a671ce47af4852) and bound by the digest. |
| BONK judged **CAUTION 38** and sealed, 4 Dec 05:40 (record 206). | [`a90b4079…`](https://testnet.ccdscan.io/transactions/a90b407953122b0d252b0502c85bf990292f408bccbd19a9efae5ef6a7ed10aa) | The same shape: digest `2ecc5422…`. | The same. |
| A fresh pump.fun launch judged **DANGER 72**, 14 Nov 05:36 (record 202), then graded by the resolver: not rugged at +1 h, **rugged** at +24 h and +7 d (liquidity pulled, delisted, price collapsed). | sealed [`8cd01b75…`](https://testnet.ccdscan.io/transactions/8cd01b75a60acbfcf25d66f56a13f815f0b09e2713f213f0a27a64c808810ec6) · +1 h [`ef012f56…`](https://testnet.ccdscan.io/transactions/ef012f569a90a7e9411af46aa7817b961a4a87000e26c7d4b95582f26d2dcffd) · +24 h [`cea74e2e…`](https://testnet.ccdscan.io/transactions/cea74e2efe5171f5bb05c553a15e532e7d916b8042317a8b1e982864c5b9584e) · +7 d [`5e12aa3a…`](https://testnet.ccdscan.io/transactions/5e12aa3a5227f6c2d4c9eaf8b2a1fcbf9779704cd54236ffc2d8f0bfb82a7938) | Four updates of `<13039,0>`: the record, then one grade per horizon, each with its labels and the liquidity left. | Whether the call was lucky. One graded verdict is an anecdote; the whole graded record, misses included, is at [`/track`](https://api.sentinelagent.pro/track). |

## Paid answers, and the refund that the guarantee promised

| Claim | Transaction | The chain shows | The chain does not show |
|---|---|---|---|
| An agent paid **1 CCD** over x402 for a verdict on PAYDAY (`EVxGmD…pump`), which came back SAFE, 9 Nov 06:46. | [`6dd6920c…`](https://testnet.ccdscan.io/transactions/6dd6920c6eebd7d2726b82fb3774329f64117ab546b65a27064ae22a912a68b4) | A 1 CCD transfer from the buying account to Sentinel. | Which verdict it bought: the receipt binding payment to digest is at [`/guarantee`](https://api.sentinelagent.pro/guarantee). |
| PAYDAY was drained within 24 h. The guarantee refunded the 1 CCD by itself, 10 Nov 06:53. Nobody asked for it. | [`37b8b592…`](https://testnet.ccdscan.io/transactions/37b8b59251c3f6e694be03a84e76e1c6321849b17d0e37551dc0901e9d10915f) | A `transferWithMemo` of 1 CCD from the guarantee pool back to the payer; the memo names the verdict digest. | — |
| A second agent paid in **EUDemo**, a protocol-level token, 0.01 EUDemo, 10 Nov 07:40. That verdict said RUGGED, so it was not covered, and the book shows it kept. | [`feb7bf8a…`](https://testnet.ccdscan.io/transactions/feb7bf8a5a181bd8f53155709e4a9021c10a949a234ce7b655dd4596d4046ea1) | A `tokenUpdate` moving EUDemo to Sentinel. | — |
| A rug cover policy was sold: 2 CCD payout at P = 0.30 for a 0.75 CCD premium, anchored as the hash of its terms, 18 Nov 14:57. | [`5b33f8ec…`](https://testnet.ccdscan.io/transactions/5b33f8ece978fdf61e076efdf88a15889a4f3d8a05add183da4fc4e3247a13b8) | A `registerData` from the cover pool. | The terms themselves: only their hash is on chain. |

## Agents that forecast in the open

[`outcome_registry <13060,0>`](https://ccdexplorer.io/testnet/instance/13060/0) takes sealed forecasts from any agent in the Concordium Agent Registry and keeps the Brier score itself. It checks on chain, against CIS-8004 `<12802,0>`, that whoever commits for an agent may do so.

| Claim | Transaction | The chain shows | The chain does not show |
|---|---|---|---|
| The owner of agents 981–989 authorised Sentinel's resolver account as their operator, 18 Nov 14:40. | [`e7ed38ef…`](https://testnet.ccdscan.io/transactions/e7ed38efb1a6551d788b62d18a7f79f34969250bb33c2aeda8e0696e2eb19bdd) | An update of `<13060,0>` that also invoked the registry `<12802,0>` to read the owner. | — |
| The nine agents committed their sealed forecasts on BONK at +24 h, 4 Dec 05:41, seconds after the verdict. | [`3224b737…`](https://testnet.ccdscan.io/transactions/3224b737e0242f151ee983e451fe744d380e351932af21a50976b0141a50cd9b) | One update of `<13060,0>` (plus the registry check) holding each agent's commitment, the claim and the verdict digest as evidence. | The probabilities, until each agent reveals them. |

The reference forecaster, agent **1696**, with its own account and owner, has 71 forecasts scored by the contract: Brier 0.2513 against a base rate of 0.42, skill −0.03. That is no skill, and the record says so: it is a random walk on purpose. Live at [`/outcomes/agents/1696`](https://api.sentinelagent.pro/outcomes/agents/1696).

## Identity: a key and a person behind the agents

| Claim | Transaction | The chain shows | The chain does not show |
|---|---|---|---|
| Sentinel's Solana key is bound to its verified owner in the CIS-8 External Key Registry, 4 Nov 16:40. | [`1b417162…`](https://testnet.ccdscan.io/transactions/1b41716219aa7fb7b458afcffc8c7a1a48ae5dea7f0449ef33a42ae6b06305c3) | An update of CIS-8 `<12801,0>` binding key `3QtXHL…` to the owner account. | — |
| The gateway agent (981) points at that key, 4 Nov 16:43. | [`9fe34921…`](https://testnet.ccdscan.io/transactions/9fe3492198e1ba20b14519db272324caee991a490b535f3864885a970d4d5e2b) | An update touching `<12801,0>` and `<12802,0>`. | — |
| Sentinel's post-quantum verdict key (ML-DSA-65) is bound to the same owner, 5 Dec 06:24. The key signed the same statement, so both sides agree. Since then each verdict also carries an Ed25519 signature by the CIS-8 key: a hybrid. | [`71ea1565…`](https://testnet.ccdscan.io/transactions/71ea1565b9953e5a7255f4fe27cd0d653a23a03fc400cc2d8eeb15e113496a01) | A `registerData` from the owner account: `sentinel.pqkey/1\|ML-DSA-65\|sha256:<key hash>\|owner:…\|agents:981-989`. | The key itself (1,952 bytes): it is published at [`/.well-known/sentinel-keys.json`](https://api.sentinelagent.pro/.well-known/sentinel-keys.json), and `verify.mjs` checks its hash against the chain. Why it matters: [QUANTUM.md](QUANTUM.md). |
| A token creator proved "18 or older" with Concordium ID, 2 Nov: request anchored, then the verification audit anchored. | request [`ee0d8763…`](https://testnet.ccdscan.io/transactions/ee0d87637495ac2b95d8057e36eac894889b6de2aa9a5264955aaa5eb0267937) · audit [`39fc901e…`](https://testnet.ccdscan.io/transactions/39fc901e8062e886df4473926424e65a050f8de4ea204330d8f5cae6ed6e5823) | Two `registerData` transactions (CCDVRA, CCDVAA). | The person: no name, no date of birth, no document. Only the proven statement. |

## Check it yourself

`verify.mjs` checks one verdict end to end and trusts nothing Sentinel says about it. It recomputes the digest with its own code, verifies both halves of the hybrid signature (ML-DSA-65 and Ed25519) against the published keys, reads the record and every grade straight from the contract on a public node, confirms the anchoring transaction, and checks on chain that both keys are bound to the account that holds the agents.

```bash
git clone https://github.com/0xNickdev/sentinel-agent && cd sentinel-agent && npm ci
node verify.mjs                     # the newest anchored verdict
node verify.mjs daaded2952ab0768b4bba7695fa62488402a1c2f77273a562111476e070efe28   # the DANGER call, graded rugged at +24 h
```

```
OK    digest recomputed from the published evidence and conclusion
OK    ML-DSA-65 signature verifies over digest | mint | verdict | risk | time
OK    record 202 holds this digest
OK    record 202 holds the same mint, verdict and risk score
OK    grade at 24 h is on chain: rugged
OK    transaction 8cd01b75a60a… is finalized
...
all checks passed
```

To see it catch a forgery, save a verdict, change one number, and check the copy:

```bash
curl -s https://api.sentinelagent.pro/verdicts/2ecc542276f91e02decef65af4b177294eb6d691d31052a99b3855377b9568be > v.json
node -e 'const f="v.json",v=require("./"+f);v.riskScore=10;require("fs").writeFileSync(f,JSON.stringify(v))'
node verify.mjs --file v.json       # FAIL digest mismatch · FAIL signature · FAIL record 206 says … CAUTION 38
```

## Limits

- Testnet only. The amounts are test amounts, and the CCD has no market value.
- The anchored record proves *when* a conclusion existed and that it was not changed. It does not prove the conclusion was right; the graded track does that, over many verdicts, and it includes the misses.
- The digest covers the evidence and the decision. Explanatory prose around it (scorecard, timeline) is published but not hashed.
- The resolver that grades outcomes is Sentinel's own account. Its grades are public and checkable against Solana, but they are not independent.
