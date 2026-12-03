//! Test double of the Concordium Agent Registry (CIS-8004), enough for the outcome registry's tests:
//! `mint(token_id, owner)` and the CIS-2 `balanceOf` query, with the registry's wire format
//! (token id = u64 little-endian in a length-prefixed byte vector, amounts as LEB128).
#![cfg_attr(target_arch = "wasm32", no_std)]
use concordium_std::*;

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S: HasStateApi = StateApi> {
    owners: StateMap<u64, AccountAddress, S>,
}

#[derive(Serialize, SchemaType)]
pub struct MintParam {
    pub token_id: u64,
    pub owner: AccountAddress,
}

#[init(contract = "CIS-8004")]
fn init(_ctx: &InitContext, sb: &mut StateBuilder) -> InitResult<State> {
    Ok(State { owners: sb.new_map() })
}

#[receive(contract = "CIS-8004", name = "mint", parameter = "MintParam", mutable)]
fn mint(ctx: &ReceiveContext, host: &mut Host<State>) -> ReceiveResult<()> {
    let p: MintParam = ctx.parameter_cursor().get()?;
    let _ = host.state_mut().owners.insert(p.token_id, p.owner);
    Ok(())
}

/// CIS-2 balanceOf: u16 count, then per query a token id (u8 length + bytes) and an Address.
/// Answers u16 count, then one LEB128 amount per query (1 for the owner, 0 otherwise).
#[receive(contract = "CIS-8004", name = "balanceOf")]
fn balance_of(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<RawReturnValue> {
    let mut cur = ctx.parameter_cursor();
    let n: u16 = cur.get()?;
    let mut out: Vec<u8> = Vec::new();
    out.extend_from_slice(&n.to_le_bytes());
    for _ in 0..n {
        let len: u8 = cur.get()?;
        let mut id = [0u8; 8];
        if len != 8 {
            return Err(Reject::default());
        }
        cur.read_exact(&mut id)?;
        let addr: Address = cur.get()?;
        let token = u64::from_le_bytes(id);
        let owns = match (addr, host.state().owners.get(&token)) {
            (Address::Account(a), Some(o)) => a == *o,
            _ => false,
        };
        out.push(if owns { 1 } else { 0 });
    }
    Ok(RawReturnValue(out))
}

pub struct RawReturnValue(pub Vec<u8>);
impl Serial for RawReturnValue {
    fn serial<W: Write>(&self, out: &mut W) -> Result<(), W::Err> { out.write_all(&self.0) }
}
