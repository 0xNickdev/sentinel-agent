//! Proof-of-Outcome: an outcome-graded reputation registry for agents in the Concordium Agent Registry.
//!
//! A badge says who stands behind an agent. It does not say whether the agent has been right. Here an
//! agent's reputation is earned only by forecasts sealed before the outcome and scored after it, and the
//! score is kept by this contract, not by the agent, the resolver or anyone's server.
//!
//! Lifecycle of one forecast
//! 1. `commit`: the agent's registry owner (checked on chain against the CIS-8004 Agent Registry), or an
//!    operator that owner authorised here, seals a forecast: a claim, a sha256 commitment to the
//!    probability, the account that will resolve it, and when. The probability may be revealed in the
//!    same call (open forecast) or kept hidden until later (sealed forecast).
//! 2. `reveal`: the committer opens a sealed forecast; the contract checks it against the commitment.
//! 3. `resolve`: the resolver named at commit time posts what happened, once, after `resolves_at`.
//! 4. Revealed + resolved: the contract scores it (Brier) into the agent's running record.
//!    Sealed and never revealed by `reveal_by`: anyone may `forfeit` it, and it counts at the worst
//!    possible score. An agent cannot keep its good calls and hide its bad ones.
//!
//! commitment = sha256(agent_id u64 LE ‖ probability_bps u16 LE ‖ salt[32] ‖ claim UTF-8)
//! Brier is kept in units of 1e-8: (probability_bps − 10000·outcome)², 0 (perfect) … 100_000_000 (worst).
#![cfg_attr(target_arch = "wasm32", no_std)]
use concordium_std::*;

pub type Hash = [u8; 32];

/// Worst possible Brier score, in units of 1e-8.
pub const WORST_BRIER: u64 = 100_000_000;
const MAX_CLAIM: usize = 96;
const MAX_BATCH: usize = 16;
const MAX_REVEAL_WINDOW: u64 = 30 * 86_400;
const MAX_PAGE: u64 = 50;

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    /// committed; probability hidden or outcome pending
    Open,
    /// probability known, outcome pending
    Revealed,
    /// revealed and resolved: counted in the agent's score
    Scored,
    /// never revealed in time: counted at the worst score
    Forfeited,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct Forecast {
    /// CIS-8004 token id of the agent in the Agent Registry
    pub agent_id: u64,
    pub committer: AccountAddress,
    /// what is forecast, e.g. "sentinel.rug/v3:solana:<mint>@86400"; free text, at most 96 bytes
    pub claim: String,
    /// sha256 commitment to the probability (see the module docs)
    pub commitment: Hash,
    /// digest of the artifact behind the forecast (e.g. a signed verdict); zeros when none
    pub evidence: Hash,
    /// P(claim is true) in basis points, once revealed
    pub probability_bps: Option<u16>,
    /// the only account allowed to resolve it
    pub resolver: AccountAddress,
    /// unix seconds: not resolvable before
    pub resolves_at: u64,
    /// unix seconds: a sealed forecast not revealed by then can be forfeited
    pub reveal_by: u64,
    pub committed_at: u64,
    pub outcome: Option<bool>,
    /// digest of the data the resolver read; zeros when none
    pub outcome_evidence: Hash,
    pub resolved_at: Option<u64>,
    pub status: Status,
    /// in units of 1e-8, once scored or forfeited
    pub brier: Option<u64>,
}

/// An agent's running record. Brier and skill are derived: brier = brier_sum / (scored + forfeited) / 1e8,
/// base rate = yes / scored, skill = 1 − brier / (base·(1 − base)).
#[derive(Serialize, SchemaType, Clone, Default, PartialEq, Eq, Debug)]
pub struct AgentScore {
    pub committed: u64,
    pub revealed: u64,
    pub resolved: u64,
    pub scored: u64,
    pub forfeited: u64,
    /// sum of Brier over scored and forfeited forecasts, units of 1e-8
    pub brier_sum: u64,
    /// scored forecasts whose claim came true
    pub yes: u64,
    /// sum of revealed probabilities over scored forecasts, basis points
    pub probability_sum: u64,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct RevealData {
    pub probability_bps: u16,
    pub salt: Hash,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct CommitParam {
    pub agent_id: u64,
    pub claim: String,
    pub commitment: Hash,
    pub evidence: Hash,
    pub resolver: AccountAddress,
    pub resolves_at: u64,
    /// seconds after resolves_at a sealed forecast may still be revealed (at most 30 days)
    pub reveal_window: u64,
    /// reveal in the same call: an open forecast
    pub reveal: Option<RevealData>,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct RevealParam {
    pub seq: u64,
    pub probability_bps: u16,
    pub salt: Hash,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct ResolveParam {
    pub seq: u64,
    pub outcome: bool,
    pub evidence: Hash,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct OperatorParam {
    pub agent_id: u64,
    pub operator: AccountAddress,
    pub allowed: bool,
}

#[derive(Serialize, SchemaType)]
pub struct OperatorQuery {
    pub agent_id: u64,
    pub operator: AccountAddress,
}

#[derive(Serialize, SchemaType)]
pub struct PageParam {
    pub from: u64,
    pub limit: u64,
}

#[derive(Serialize, SchemaType)]
pub struct InitParam {
    /// the CIS-8004 Agent Registry whose token owners may commit
    pub registry: ContractAddress,
}

#[derive(Serialize, SchemaType)]
pub struct Info {
    pub registry: ContractAddress,
    pub count: u64,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S: HasStateApi = StateApi> {
    registry: ContractAddress,
    forecasts: StateMap<u64, Forecast, S>,
    scores: StateMap<u64, AgentScore, S>,
    /// (agent, operator) → the owner who authorised it; re-checked against the registry on every use
    operators: StateMap<(u64, AccountAddress), AccountAddress, S>,
    next_seq: u64,
}

#[derive(Serialize, SchemaType, Debug, PartialEq, Eq, Reject)]
pub enum Error {
    #[from(ParseError)]
    ParseParams,
    #[from(LogError)]
    LogFull,
    /// only the agent's registry owner or an operator it authorised may commit for it
    NotAgentOwner,
    /// only the committer may reveal; only the named resolver may resolve
    Unauthorized,
    NotFound,
    TooLong,
    EmptyBatch,
    BatchTooLarge,
    InvalidProbability,
    /// resolves_at must be in the future at commit time
    ResolvesInPast,
    RevealWindowTooLong,
    /// the revealed probability and salt do not hash to the commitment
    CommitmentMismatch,
    AlreadyRevealed,
    AlreadyResolved,
    TooEarly,
    /// the reveal window has closed
    RevealClosed,
    /// the forecast was revealed (or forfeited already): nothing to forfeit
    NotForfeitable,
    /// the registry could not be queried
    RegistryCall,
}

#[derive(Serialize, SchemaType, Debug, PartialEq, Eq)]
pub enum Event {
    Committed { seq: u64, agent_id: u64, committer: AccountAddress, claim: String, commitment: Hash, resolves_at: u64 },
    Revealed { seq: u64, probability_bps: u16 },
    Resolved { seq: u64, outcome: bool },
    Scored { seq: u64, agent_id: u64, brier: u64 },
    Forfeited { seq: u64, agent_id: u64 },
    OperatorChanged { agent_id: u64, operator: AccountAddress, owner: AccountAddress, allowed: bool },
}

fn now_s(ctx: &ReceiveContext) -> u64 { ctx.metadata().block_time().timestamp_millis() / 1000 }

fn sender_account(ctx: &ReceiveContext) -> Result<AccountAddress, Error> {
    match ctx.sender() {
        Address::Account(a) => Ok(a),
        Address::Contract(_) => Err(Error::Unauthorized),
    }
}

/// The preimage the commitment hashes; public so off-chain clients and tests build the same bytes.
pub fn commitment_preimage(agent_id: u64, probability_bps: u16, salt: &Hash, claim: &str) -> Vec<u8> {
    let mut b = Vec::with_capacity(8 + 2 + 32 + claim.len());
    b.extend_from_slice(&agent_id.to_le_bytes());
    b.extend_from_slice(&probability_bps.to_le_bytes());
    b.extend_from_slice(salt);
    b.extend_from_slice(claim.as_bytes());
    b
}

pub fn brier_of(probability_bps: u16, outcome: bool) -> u64 {
    let target: i64 = if outcome { 10_000 } else { 0 };
    let d = i64::from(probability_bps) - target;
    (d * d) as u64
}

/// CIS-2 `balanceOf` on the Agent Registry for one (token, account): true when the account holds the agent.
struct BalanceOfOne {
    token: u64,
    account: AccountAddress,
}
impl Serial for BalanceOfOne {
    fn serial<W: Write>(&self, out: &mut W) -> Result<(), W::Err> {
        1u16.serial(out)?;
        8u8.serial(out)?;
        out.write_all(&self.token.to_le_bytes())?;
        Address::Account(self.account).serial(out)
    }
}

fn owns(host: &Host<State>, agent_id: u64, account: AccountAddress) -> Result<bool, Error> {
    let registry = host.state().registry;
    let param = to_bytes(&BalanceOfOne { token: agent_id, account });
    let r = host
        .invoke_contract_raw_read_only(&registry, Parameter::new_unchecked(&param), EntrypointName::new_unchecked("balanceOf"), Amount::zero())
        .map_err(|_| Error::RegistryCall)?;
    let mut rv = r.ok_or(Error::RegistryCall)?;
    let n: u16 = rv.get().map_err(|_| Error::RegistryCall)?;
    if n != 1 {
        return Err(Error::RegistryCall);
    }
    // One LEB128 amount: any non-zero first byte is a non-zero balance.
    let first: u8 = rv.get().map_err(|_| Error::RegistryCall)?;
    Ok(first != 0)
}

/// The account may act for the agent: it holds the agent's registry token, or the current holder authorised it here.
fn may_act_for(host: &Host<State>, agent_id: u64, account: AccountAddress) -> Result<bool, Error> {
    if owns(host, agent_id, account)? {
        return Ok(true);
    }
    let granted_by = host.state().operators.get(&(agent_id, account)).map(|o| *o);
    match granted_by {
        Some(owner) => owns(host, agent_id, owner),
        None => Ok(false),
    }
}

fn add_score(state: &mut State, agent_id: u64, f: impl FnOnce(&mut AgentScore)) {
    let mut s = state.scores.get(&agent_id).map(|s| s.clone()).unwrap_or_default();
    f(&mut s);
    let _ = state.scores.insert(agent_id, s);
}

/// Score a forecast that is now both revealed and resolved. Returns the event to log.
fn try_score(fc: &mut Forecast, seq: u64) -> Option<(Event, u64, bool, u16)> {
    match (fc.status, fc.probability_bps, fc.outcome) {
        (Status::Revealed, Some(p), Some(y)) => {
            let b = brier_of(p, y);
            fc.status = Status::Scored;
            fc.brier = Some(b);
            Some((Event::Scored { seq, agent_id: fc.agent_id, brier: b }, b, y, p))
        }
        _ => None,
    }
}

#[init(contract = "outcome_registry", parameter = "InitParam", event = "Event")]
fn init(ctx: &InitContext, sb: &mut StateBuilder) -> InitResult<State> {
    let p: InitParam = ctx.parameter_cursor().get()?;
    Ok(State { registry: p.registry, forecasts: sb.new_map(), scores: sb.new_map(), operators: sb.new_map(), next_seq: 0 })
}

/// Seal up to 16 forecasts. Returns their sequence numbers.
#[receive(contract = "outcome_registry", name = "commit", parameter = "Vec<CommitParam>", return_value = "Vec<u64>", error = "Error", enable_logger, mutable, crypto_primitives)]
fn commit(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger, crypto: &impl HasCryptoPrimitives) -> Result<Vec<u64>, Error> {
    let sender = sender_account(ctx).map_err(|_| Error::NotAgentOwner)?;
    let batch: Vec<CommitParam> = ctx.parameter_cursor().get()?;
    if batch.is_empty() {
        return Err(Error::EmptyBatch);
    }
    if batch.len() > MAX_BATCH {
        return Err(Error::BatchTooLarge);
    }
    let now = now_s(ctx);
    // All checks first (the registry is read-only); then write.
    let mut checked: Vec<(u64, bool)> = Vec::new();
    for p in batch.iter() {
        if p.claim.is_empty() || p.claim.len() > MAX_CLAIM {
            return Err(Error::TooLong);
        }
        if p.resolves_at <= now {
            return Err(Error::ResolvesInPast);
        }
        if p.reveal_window > MAX_REVEAL_WINDOW {
            return Err(Error::RevealWindowTooLong);
        }
        if let Some(r) = &p.reveal {
            if r.probability_bps > 10_000 {
                return Err(Error::InvalidProbability);
            }
            if crypto.hash_sha2_256(&commitment_preimage(p.agent_id, r.probability_bps, &r.salt, &p.claim)).0 != p.commitment {
                return Err(Error::CommitmentMismatch);
            }
        }
        if !checked.iter().any(|(a, _)| *a == p.agent_id) {
            let ok = may_act_for(host, p.agent_id, sender)?;
            checked.push((p.agent_id, ok));
        }
        if !checked.iter().any(|(a, ok)| *a == p.agent_id && *ok) {
            return Err(Error::NotAgentOwner);
        }
    }
    let mut seqs = Vec::with_capacity(batch.len());
    for p in batch {
        let seq = host.state().next_seq;
        let revealed = p.reveal.as_ref().map(|r| r.probability_bps);
        let fc = Forecast {
            agent_id: p.agent_id,
            committer: sender,
            claim: p.claim,
            commitment: p.commitment,
            evidence: p.evidence,
            probability_bps: revealed,
            resolver: p.resolver,
            resolves_at: p.resolves_at,
            reveal_by: p.resolves_at + p.reveal_window,
            committed_at: now,
            outcome: None,
            outcome_evidence: [0u8; 32],
            resolved_at: None,
            status: if revealed.is_some() { Status::Revealed } else { Status::Open },
            brier: None,
        };
        logger.log(&Event::Committed { seq, agent_id: fc.agent_id, committer: sender, claim: fc.claim.clone(), commitment: fc.commitment, resolves_at: fc.resolves_at })?;
        if let Some(pb) = revealed {
            logger.log(&Event::Revealed { seq, probability_bps: pb })?;
        }
        let state = host.state_mut();
        add_score(state, fc.agent_id, |s| {
            s.committed += 1;
            if revealed.is_some() {
                s.revealed += 1;
            }
        });
        let _ = state.forecasts.insert(seq, fc);
        state.next_seq = seq + 1;
        seqs.push(seq);
    }
    Ok(seqs)
}

/// Open sealed forecasts. Only the committer, and only until reveal_by.
#[receive(contract = "outcome_registry", name = "reveal", parameter = "Vec<RevealParam>", error = "Error", enable_logger, mutable, crypto_primitives)]
fn reveal(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger, crypto: &impl HasCryptoPrimitives) -> Result<(), Error> {
    let sender = sender_account(ctx)?;
    let batch: Vec<RevealParam> = ctx.parameter_cursor().get()?;
    if batch.is_empty() {
        return Err(Error::EmptyBatch);
    }
    if batch.len() > MAX_BATCH {
        return Err(Error::BatchTooLarge);
    }
    let now = now_s(ctx);
    for p in batch {
        let mut fc = host.state().forecasts.get(&p.seq).map(|f| f.clone()).ok_or(Error::NotFound)?;
        if fc.committer != sender {
            return Err(Error::Unauthorized);
        }
        if fc.probability_bps.is_some() || fc.status != Status::Open {
            return Err(Error::AlreadyRevealed);
        }
        if now > fc.reveal_by {
            return Err(Error::RevealClosed);
        }
        if p.probability_bps > 10_000 {
            return Err(Error::InvalidProbability);
        }
        if crypto.hash_sha2_256(&commitment_preimage(fc.agent_id, p.probability_bps, &p.salt, &fc.claim)).0 != fc.commitment {
            return Err(Error::CommitmentMismatch);
        }
        fc.probability_bps = Some(p.probability_bps);
        fc.status = Status::Revealed;
        logger.log(&Event::Revealed { seq: p.seq, probability_bps: p.probability_bps })?;
        let scored = try_score(&mut fc, p.seq);
        let agent = fc.agent_id;
        let state = host.state_mut();
        add_score(state, agent, |s| {
            s.revealed += 1;
            if let Some((_, b, y, pb)) = &scored {
                s.scored += 1;
                s.brier_sum += *b;
                s.yes += u64::from(*y);
                s.probability_sum += u64::from(*pb);
            }
        });
        let _ = state.forecasts.insert(p.seq, fc);
        if let Some((ev, ..)) = scored {
            logger.log(&ev)?;
        }
    }
    Ok(())
}

/// Post outcomes. Only the resolver named at commit time, once, and not before resolves_at.
#[receive(contract = "outcome_registry", name = "resolve", parameter = "Vec<ResolveParam>", error = "Error", enable_logger, mutable)]
fn resolve(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let sender = sender_account(ctx)?;
    let batch: Vec<ResolveParam> = ctx.parameter_cursor().get()?;
    if batch.is_empty() {
        return Err(Error::EmptyBatch);
    }
    if batch.len() > MAX_BATCH {
        return Err(Error::BatchTooLarge);
    }
    let now = now_s(ctx);
    for p in batch {
        let mut fc = host.state().forecasts.get(&p.seq).map(|f| f.clone()).ok_or(Error::NotFound)?;
        if fc.resolver != sender {
            return Err(Error::Unauthorized);
        }
        if fc.outcome.is_some() {
            return Err(Error::AlreadyResolved);
        }
        if now < fc.resolves_at {
            return Err(Error::TooEarly);
        }
        fc.outcome = Some(p.outcome);
        fc.outcome_evidence = p.evidence;
        fc.resolved_at = Some(now);
        logger.log(&Event::Resolved { seq: p.seq, outcome: p.outcome })?;
        let scored = try_score(&mut fc, p.seq);
        let agent = fc.agent_id;
        let state = host.state_mut();
        add_score(state, agent, |s| {
            s.resolved += 1;
            if let Some((_, b, y, pb)) = &scored {
                s.scored += 1;
                s.brier_sum += *b;
                s.yes += u64::from(*y);
                s.probability_sum += u64::from(*pb);
            }
        });
        let _ = state.forecasts.insert(p.seq, fc);
        if let Some((ev, ..)) = scored {
            logger.log(&ev)?;
        }
    }
    Ok(())
}

/// Anyone: a sealed forecast still hidden after reveal_by counts at the worst score.
#[receive(contract = "outcome_registry", name = "forfeit", parameter = "Vec<u64>", error = "Error", enable_logger, mutable)]
fn forfeit(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let batch: Vec<u64> = ctx.parameter_cursor().get()?;
    if batch.is_empty() {
        return Err(Error::EmptyBatch);
    }
    if batch.len() > MAX_BATCH {
        return Err(Error::BatchTooLarge);
    }
    let now = now_s(ctx);
    for seq in batch {
        let mut fc = host.state().forecasts.get(&seq).map(|f| f.clone()).ok_or(Error::NotFound)?;
        if fc.status != Status::Open || fc.probability_bps.is_some() {
            return Err(Error::NotForfeitable);
        }
        if now <= fc.reveal_by {
            return Err(Error::TooEarly);
        }
        fc.status = Status::Forfeited;
        fc.brier = Some(WORST_BRIER);
        let agent = fc.agent_id;
        let state = host.state_mut();
        add_score(state, agent, |s| {
            s.forfeited += 1;
            s.brier_sum += WORST_BRIER;
        });
        let _ = state.forecasts.insert(seq, fc);
        logger.log(&Event::Forfeited { seq, agent_id: agent })?;
    }
    Ok(())
}

/// The agent's registry owner lets another account commit for the agent (or stops it). Checked on chain.
#[receive(contract = "outcome_registry", name = "setOperator", parameter = "Vec<OperatorParam>", error = "Error", enable_logger, mutable)]
fn set_operator(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let sender = sender_account(ctx).map_err(|_| Error::NotAgentOwner)?;
    let batch: Vec<OperatorParam> = ctx.parameter_cursor().get()?;
    if batch.is_empty() {
        return Err(Error::EmptyBatch);
    }
    if batch.len() > MAX_BATCH {
        return Err(Error::BatchTooLarge);
    }
    for p in batch.iter() {
        if !owns(host, p.agent_id, sender)? {
            return Err(Error::NotAgentOwner);
        }
    }
    for p in batch {
        let state = host.state_mut();
        if p.allowed {
            let _ = state.operators.insert((p.agent_id, p.operator), sender);
        } else {
            state.operators.remove(&(p.agent_id, p.operator));
        }
        logger.log(&Event::OperatorChanged { agent_id: p.agent_id, operator: p.operator, owner: sender, allowed: p.allowed })?;
    }
    Ok(())
}

#[receive(contract = "outcome_registry", name = "forecast", parameter = "u64", return_value = "Forecast", error = "Error")]
fn view_forecast(ctx: &ReceiveContext, host: &Host<State>) -> Result<Forecast, Error> {
    let seq: u64 = ctx.parameter_cursor().get()?;
    host.state().forecasts.get(&seq).map(|f| f.clone()).ok_or(Error::NotFound)
}

/// Up to 50 forecasts from `from`, in sequence order.
#[receive(contract = "outcome_registry", name = "forecasts", parameter = "PageParam", return_value = "Vec<(u64, Forecast)>", error = "Error")]
fn view_forecasts(ctx: &ReceiveContext, host: &Host<State>) -> Result<Vec<(u64, Forecast)>, Error> {
    let p: PageParam = ctx.parameter_cursor().get()?;
    let end = core::cmp::min(host.state().next_seq, p.from.saturating_add(core::cmp::min(p.limit, MAX_PAGE)));
    let mut out = Vec::new();
    let mut s = p.from;
    while s < end {
        if let Some(f) = host.state().forecasts.get(&s) {
            out.push((s, f.clone()));
        }
        s += 1;
    }
    Ok(out)
}

#[receive(contract = "outcome_registry", name = "agent", parameter = "u64", return_value = "AgentScore")]
fn view_agent(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<AgentScore> {
    let id: u64 = ctx.parameter_cursor().get()?;
    Ok(host.state().scores.get(&id).map(|s| s.clone()).unwrap_or_default())
}

#[receive(contract = "outcome_registry", name = "operator", parameter = "OperatorQuery", return_value = "Option<AccountAddress>")]
fn view_operator(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Option<AccountAddress>> {
    let q: OperatorQuery = ctx.parameter_cursor().get()?;
    Ok(host.state().operators.get(&(q.agent_id, q.operator)).map(|o| *o))
}

#[receive(contract = "outcome_registry", name = "info", return_value = "Info")]
fn info(_ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Info> {
    Ok(Info { registry: host.state().registry, count: host.state().next_seq })
}
