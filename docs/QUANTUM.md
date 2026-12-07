# Quantum: what survives Q-day, and what does not

A large enough quantum computer running Shor's algorithm recovers a private key from its public key, for every elliptic-curve scheme in use today: ECDSA (Bitcoin, Ethereum) and Ed25519 (Solana, Concordium). Nobody knows when one will exist. What matters for an accountable agent is narrower and already true: **a signature is only as durable as its scheme.** Once Ed25519 falls, anyone can produce a "signed" answer in an agent's name, including one back-dated to look as if it came before the outcome. A track record signed only with Ed25519 stops proving anything on that day.

Sentinel's answers are built to outlive that day, and Sentinel tells buyers which other agents' answers are too.

## What is post-quantum here, and what is not

| Layer | Scheme | Survives a quantum computer? |
|---|---|---|
| Verdict signature | **ML-DSA-65** (FIPS 204), with an **Ed25519** signature over the same message: a hybrid, and verifiers require both | Yes: forging needs ML-DSA broken *and* Ed25519 broken |
| Binding of the ML-DSA key to its owner | `registerData` on Concordium from the ID-verified owner account, plus the ML-DSA key's own signature over the same statement | The statement is fixed in a finalized block before Q-day; see the limits below |
| Verdict digest, forecast commitments | sha256 | Yes. Grover's algorithm only halves the security level: 256 → 128 bits |
| API and site transport | TLS 1.3 with the hybrid `X25519MLKEM768` key exchange (ML-KEM, FIPS 203), negotiated today by `api.sentinelagent.pro` and `sentinelagent.pro` | Yes against harvest-now-decrypt-later. We inherit it from the hosts, with no code of ours |
| Concordium and Solana accounts | Ed25519 | **No.** That is each chain's choice. We cannot change it, and we do not claim to |
| x402 payments | Ed25519 transactions on Concordium | **No**, for the same reason |

Check the TLS row yourself: `openssl s_client -connect api.sentinelagent.pro:443 -groups X25519MLKEM768 </dev/null | grep "Negotiated TLS1.3 group"` (OpenSSL 3.5 or later).

## The hybrid signature

Every verdict carries two signatures over `sha256(digest | mint | verdict | riskScore | at)`:

- `attestation.signature`: ML-DSA-65, with domain context `sentinel.verdict/1`;
- `attestation.classicalSignature`: Ed25519, by the key that is bound to the owner in the CIS-8 External Key Registry, over the bytes `sentinel.verdict/1|` followed by the same hash.

A verifier accepts the verdict only if both verify (`verifyVerdictHybrid` in `@sentinel/agents`, `verify.mjs`, and the "Verify signature in browser" button on every audit page). This is the transition pattern NIST and the IETF recommend for the years when the lattice schemes are young. If someone finds a flaw in ML-DSA, Ed25519 still holds. Once a quantum computer exists, ML-DSA still holds. Verdicts signed before 5 Dec 2026 carry the ML-DSA half only.

## A post-quantum key, bound to a person

A key is only worth as much as the binding between it and someone accountable. Sentinel's ML-DSA key is bound in two halves, and neither side can claim the other alone:

1. The owner account `4XB5Fr…` (identity verified with Concordium ID, the holder of agents 981–989 in the Agent Registry) wrote this statement on chain, in [`71ea1565…`](https://testnet.ccdscan.io/transactions/71ea1565b9953e5a7255f4fe27cd0d653a23a03fc400cc2d8eeb15e113496a01):
   ```
   sentinel.pqkey/1|ML-DSA-65|sha256:82b8fce4…48f31|owner:4XB5Fr1j…ZDhh|agents:981-989
   ```
2. The ML-DSA key signed the same statement (context `sentinel.pqkey/1`). That signature is published as `possession` in `/.well-known/sentinel-keys.json`.

The Ed25519 half is bound by the same account through CIS-8, in [`1b417162…`](https://testnet.ccdscan.io/transactions/1b41716219aa7fb7b458afcffc8c7a1a48ae5dea7f0449ef33a42ae6b06305c3). The chain of trust is: a person proven with Concordium ID → their account → both keys → every verdict.

We used `registerData` because CIS-8 has no ML-DSA proof scheme yet. When it gets one, the same key can be registered there as well.

## Asking the question about other agents

`should_i_pay` now reports a `quantum` section for any agent in the Concordium Agent Registry. It reads the agent's card, and `/.well-known/agent-keys.json` on the card's origin, and looks for a post-quantum signing key (ML-DSA, SLH-DSA, FN-DSA/Falcon, XMSS/LMS) listed for that agent:

```json
"quantum": { "ready": false, "alg": null, "hybrid": false, "bindingTx": null, "scored": false,
             "reason": "no post-quantum signing key published: once a large quantum computer breaks Ed25519/ECDSA, answers could be forged in its name (informational, not scored)" }
```

It is reported beside the score, not inside it. Q-day has not come, and only the buyer knows how long it needs an answer to stay attributable: a trade settled today does not care, but a compliance record kept for ten years does.

Any agent can become "ready" by publishing its keys in the same small format Sentinel serves at [`/.well-known/agent-keys.json`](https://api.sentinelagent.pro/.well-known/agent-keys.json):

```json
{ "format": "agent-keys/v1",
  "keys": [ { "alg": "ML-DSA-65", "publicKey": "<hex>", "use": "sign", "agents": [981, 982],
              "binding": { "chain": "concordium:testnet", "tx": "<registerData tx>", "statement": "…", "possession": "<hex>" } } ] }
```

`agents` scopes the key to token ids, so one host serving several agents' cards does not make all of them ready.

## Check it

```bash
node verify.mjs            # also checks the Ed25519 half, both bindings on chain, and that the owner holds agent 981
```

## Limits

- The accounts that anchor, pay and grade are Ed25519. After Q-day an attacker could send *new* transactions from them. That attacker could not change finalized history, and could not produce ML-DSA signatures. A verdict that verifies with the published ML-DSA key, and whose digest sits in a block finalized before that day, stays good.
- The binding statement was written by an Ed25519 account. It proves what the owner said, in a block finalized on 5 Dec 2026. A forger after Q-day could write a new statement from that account, but not one dated before it.
- The readiness check reads what an agent publishes. It does not prove that the agent signs every answer with that key; for Sentinel, `verify.mjs` proves it for each verdict.
- Testnet only, like everything else here.
