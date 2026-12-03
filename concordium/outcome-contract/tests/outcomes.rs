//! Off-chain tests of the outcome registry against a test double of the CIS-8004 Agent Registry.
//! Build both modules first:
//!   cargo concordium build --out outcome_registry.wasm.v1 --schema-out schema.bin
//!   (cd mock-registry && cargo concordium build --out mock_cis8004.wasm.v1)
use concordium_smart_contract_testing::*;
use concordium_std::{Deserial, Serial};
use sentinel_outcomes::*;
use sha2::{Digest, Sha256};

const OWNER: AccountAddress = AccountAddress([1u8; 32]);
const OPERATOR: AccountAddress = AccountAddress([2u8; 32]);
const STRANGER: AccountAddress = AccountAddress([3u8; 32]);
const RESOLVER: AccountAddress = AccountAddress([4u8; 32]);
const AGENT: u64 = 982;
const SIGNER: Signer = Signer::with_one_key();
const T0: u64 = 1_800_000_000;

#[derive(concordium_std::Serial)]
struct MintParam { token_id: u64, owner: AccountAddress }

struct T { chain: Chain, reg: ContractAddress, oc: ContractAddress }

fn setup() -> T {
    let mut chain = Chain::builder().block_time(Timestamp::from_timestamp_millis(T0 * 1000)).build().unwrap();
    for a in [OWNER, OPERATOR, STRANGER, RESOLVER] { chain.create_account(Account::new(a, Amount::from_ccd(10_000))); }
    let mock = chain.module_deploy_v1(SIGNER, OWNER, module_load_v1("mock-registry/mock_cis8004.wasm.v1").expect("build mock-registry first")).unwrap();
    let reg = chain.contract_init(SIGNER, OWNER, Energy::from(10_000), InitContractPayload { amount: Amount::zero(), mod_ref: mock.module_reference, init_name: OwnedContractName::new_unchecked("init_CIS-8004".into()), param: OwnedParameter::empty() }).unwrap().contract_address;
    chain.contract_update(SIGNER, OWNER, Address::Account(OWNER), Energy::from(10_000), UpdateContractPayload { amount: Amount::zero(), address: reg, receive_name: OwnedReceiveName::new_unchecked("CIS-8004.mint".into()), message: OwnedParameter::from_serial(&MintParam { token_id: AGENT, owner: OWNER }).unwrap() }).unwrap();
    let m = chain.module_deploy_v1(SIGNER, OWNER, module_load_v1("outcome_registry.wasm.v1").expect("build the module first")).unwrap();
    let oc = chain.contract_init(SIGNER, OWNER, Energy::from(10_000), InitContractPayload { amount: Amount::zero(), mod_ref: m.module_reference, init_name: OwnedContractName::new_unchecked("init_outcome_registry".into()), param: OwnedParameter::from_serial(&InitParam { registry: reg }).unwrap() }).unwrap().contract_address;
    T { chain, reg, oc }
}

impl T {
    fn call(&mut self, who: AccountAddress, name: &str, p: &impl Serial) -> Result<ContractInvokeSuccess, ContractInvokeError> {
        self.chain.contract_update(SIGNER, who, Address::Account(who), Energy::from(200_000), UpdateContractPayload { amount: Amount::zero(), address: self.oc, receive_name: OwnedReceiveName::new_unchecked(format!("outcome_registry.{name}")), message: OwnedParameter::from_serial(p).unwrap() })
    }
    fn view<R: Deserial>(&self, name: &str, p: &impl Serial) -> R {
        self.chain.contract_invoke(STRANGER, Address::Account(STRANGER), Energy::from(200_000), UpdateContractPayload { amount: Amount::zero(), address: self.oc, receive_name: OwnedReceiveName::new_unchecked(format!("outcome_registry.{name}")), message: OwnedParameter::from_serial(p).unwrap() }).unwrap().parse_return_value().unwrap()
    }
    fn advance(&mut self, secs: u64) { self.chain.tick_block_time(Duration::from_seconds(secs)).unwrap(); }
    fn score(&self) -> AgentScore { self.view("agent", &AGENT) }
}

fn err(e: ContractInvokeError) -> Error { e.parse_return_value::<Error>().unwrap() }

fn commitment(agent: u64, p: u16, salt: [u8; 32], claim: &str) -> [u8; 32] { Sha256::digest(commitment_preimage(agent, p, &salt, claim)).into() }

fn sealed(agent: u64, p: u16, salt: [u8; 32], claim: &str) -> CommitParam {
    CommitParam { agent_id: agent, claim: claim.into(), commitment: commitment(agent, p, salt, claim), evidence: [9u8; 32], resolver: RESOLVER, resolves_at: T0 + 3600, reveal_window: 3600, reveal: None }
}
fn open(agent: u64, p: u16, claim: &str) -> CommitParam {
    let salt = [5u8; 32];
    CommitParam { reveal: Some(RevealData { probability_bps: p, salt }), ..sealed(agent, p, salt, claim) }
}

#[test]
fn open_forecast_is_scored_by_the_contract() {
    let mut t = setup();
    let seqs: Vec<u64> = t.call(OWNER, "commit", &vec![open(AGENT, 8_000, "rug:A"), open(AGENT, 1_000, "rug:B")]).unwrap().parse_return_value().unwrap();
    assert_eq!(seqs, vec![0, 1]);
    // Too early to resolve; only the named resolver may resolve.
    assert_eq!(err(t.call(RESOLVER, "resolve", &vec![ResolveParam { seq: 0, outcome: true, evidence: [0; 32] }]).unwrap_err()), Error::TooEarly);
    t.advance(3600);
    assert_eq!(err(t.call(OWNER, "resolve", &vec![ResolveParam { seq: 0, outcome: true, evidence: [0; 32] }]).unwrap_err()), Error::Unauthorized);
    t.call(RESOLVER, "resolve", &vec![ResolveParam { seq: 0, outcome: true, evidence: [1; 32] }, ResolveParam { seq: 1, outcome: true, evidence: [1; 32] }]).unwrap();
    assert_eq!(err(t.call(RESOLVER, "resolve", &vec![ResolveParam { seq: 0, outcome: false, evidence: [0; 32] }]).unwrap_err()), Error::AlreadyResolved);
    let s = t.score();
    assert_eq!((s.committed, s.revealed, s.resolved, s.scored, s.yes), (2, 2, 2, 2, 2));
    // (0.8-1)^2 + (0.1-1)^2 = 0.04 + 0.81, in 1e-8 units
    assert_eq!(s.brier_sum, 4_000_000 + 81_000_000);
    let f: Forecast = t.view("forecast", &0u64);
    assert_eq!(f.status, Status::Scored);
    assert_eq!(f.brier, Some(4_000_000));
}

#[test]
fn only_the_registry_owner_or_its_operator_may_commit() {
    let mut t = setup();
    assert_eq!(err(t.call(STRANGER, "commit", &vec![open(AGENT, 5_000, "x")]).unwrap_err()), Error::NotAgentOwner);
    // An agent nobody holds.
    assert_eq!(err(t.call(OWNER, "commit", &vec![open(7, 5_000, "x")]).unwrap_err()), Error::NotAgentOwner);
    // A stranger cannot appoint itself.
    assert_eq!(err(t.call(STRANGER, "setOperator", &vec![OperatorParam { agent_id: AGENT, operator: STRANGER, allowed: true }]).unwrap_err()), Error::NotAgentOwner);
    t.call(OWNER, "setOperator", &vec![OperatorParam { agent_id: AGENT, operator: OPERATOR, allowed: true }]).unwrap();
    t.call(OPERATOR, "commit", &vec![open(AGENT, 5_000, "x")]).unwrap();
    let granted: Option<AccountAddress> = t.view("operator", &OperatorQuery { agent_id: AGENT, operator: OPERATOR });
    assert_eq!(granted, Some(OWNER));
    // When the agent changes hands the old owner's grants stop working.
    t.chain.contract_update(SIGNER, OWNER, Address::Account(OWNER), Energy::from(10_000), UpdateContractPayload { amount: Amount::zero(), address: t.reg, receive_name: OwnedReceiveName::new_unchecked("CIS-8004.mint".into()), message: OwnedParameter::from_serial(&MintParam { token_id: AGENT, owner: STRANGER }).unwrap() }).unwrap();
    assert_eq!(err(t.call(OPERATOR, "commit", &vec![open(AGENT, 5_000, "y")]).unwrap_err()), Error::NotAgentOwner);
    // Revoked grants stop too.
    t.call(STRANGER, "setOperator", &vec![OperatorParam { agent_id: AGENT, operator: OPERATOR, allowed: true }]).unwrap();
    t.call(OPERATOR, "commit", &vec![open(AGENT, 5_000, "z")]).unwrap();
    t.call(STRANGER, "setOperator", &vec![OperatorParam { agent_id: AGENT, operator: OPERATOR, allowed: false }]).unwrap();
    assert_eq!(err(t.call(OPERATOR, "commit", &vec![open(AGENT, 5_000, "w")]).unwrap_err()), Error::NotAgentOwner);
}

#[test]
fn sealed_forecast_reveals_against_its_commitment() {
    let mut t = setup();
    let salt = [42u8; 32];
    t.call(OWNER, "commit", &vec![sealed(AGENT, 2_500, salt, "rug:C")]).unwrap();
    let f: Forecast = t.view("forecast", &0u64);
    assert_eq!((f.status, f.probability_bps), (Status::Open, None));
    t.advance(3600);
    t.call(RESOLVER, "resolve", &vec![ResolveParam { seq: 0, outcome: false, evidence: [0; 32] }]).unwrap();
    // A different probability, or someone else, cannot open it.
    assert_eq!(err(t.call(OWNER, "reveal", &vec![RevealParam { seq: 0, probability_bps: 100, salt }]).unwrap_err()), Error::CommitmentMismatch);
    assert_eq!(err(t.call(STRANGER, "reveal", &vec![RevealParam { seq: 0, probability_bps: 2_500, salt }]).unwrap_err()), Error::Unauthorized);
    t.call(OWNER, "reveal", &vec![RevealParam { seq: 0, probability_bps: 2_500, salt }]).unwrap();
    let s = t.score();
    assert_eq!((s.scored, s.brier_sum, s.yes), (1, 6_250_000, 0));
    assert_eq!(err(t.call(OWNER, "reveal", &vec![RevealParam { seq: 0, probability_bps: 2_500, salt }]).unwrap_err()), Error::AlreadyRevealed);
}

#[test]
fn a_hidden_forecast_never_revealed_forfeits_at_the_worst_score() {
    let mut t = setup();
    let salt = [7u8; 32];
    t.call(OWNER, "commit", &vec![sealed(AGENT, 9_900, salt, "rug:D")]).unwrap();
    t.advance(3600);
    t.call(RESOLVER, "resolve", &vec![ResolveParam { seq: 0, outcome: false, evidence: [0; 32] }]).unwrap();
    // Still inside the reveal window: nothing to forfeit yet.
    assert_eq!(err(t.call(STRANGER, "forfeit", &vec![0u64]).unwrap_err()), Error::TooEarly);
    t.advance(3601);
    assert_eq!(err(t.call(OWNER, "reveal", &vec![RevealParam { seq: 0, probability_bps: 9_900, salt }]).unwrap_err()), Error::RevealClosed);
    t.call(STRANGER, "forfeit", &vec![0u64]).unwrap();
    let s = t.score();
    assert_eq!((s.forfeited, s.scored, s.brier_sum), (1, 0, WORST_BRIER));
    assert_eq!(err(t.call(STRANGER, "forfeit", &vec![0u64]).unwrap_err()), Error::NotForfeitable);
}

#[test]
fn inputs_are_checked() {
    let mut t = setup();
    let mut c = open(AGENT, 5_000, "x");
    c.resolves_at = T0;
    assert_eq!(err(t.call(OWNER, "commit", &vec![c]).unwrap_err()), Error::ResolvesInPast);
    let mut c = open(AGENT, 5_000, "x");
    c.reveal = Some(RevealData { probability_bps: 4_000, salt: [5; 32] });
    assert_eq!(err(t.call(OWNER, "commit", &vec![c]).unwrap_err()), Error::CommitmentMismatch);
    assert_eq!(err(t.call(OWNER, "commit", &vec![open(AGENT, 5_000, &"x".repeat(97))]).unwrap_err()), Error::TooLong);
    assert_eq!(err(t.call(OWNER, "commit", &Vec::<CommitParam>::new()).unwrap_err()), Error::EmptyBatch);
    assert_eq!(err(t.call(OWNER, "commit", &(0..17).map(|i| open(AGENT, 5_000, &format!("c{i}"))).collect::<Vec<_>>()).unwrap_err()), Error::BatchTooLarge);
    t.call(OWNER, "commit", &(0..16).map(|i| open(AGENT, 5_000, &format!("c{i}"))).collect::<Vec<_>>()).unwrap();
    let page: Vec<(u64, Forecast)> = t.view("forecasts", &PageParam { from: 10, limit: 100 });
    assert_eq!(page.len(), 6);
    assert_eq!(page[0].0, 10);
    let info: Info = t.view("info", &());
    assert_eq!((info.count, info.registry), (16, t.reg));
}
