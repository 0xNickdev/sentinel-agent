import { describe, expect, it } from 'vitest';
import { keysFromSeed, randomSeedHex } from '@sentinel/agents';
import { agentIdsFrom } from '../src/gateway.js';
import { agentRange, bindingStatement, quantumReadiness, readinessFrom, signPossession, verifyPossession } from '../src/pqkey.js';

const OWNER = '4XB5Fr1jgcp9SuqTQQwyfiY7L6CncUQuvG1dY83ASpN9S4ZDhh';

describe('post-quantum key binding', () => {
  it('writes a statement under the registerData limit that names the key hash, the owner and the agents', () => {
    const k = keysFromSeed(randomSeedHex());
    const s = bindingStatement({ alg: 'ML-DSA-65', publicKeyHex: k.publicKeyHex, owner: OWNER, agents: [983, 981, 982, 984, 985, 986, 987, 988, 989] });
    expect(s).toMatch(/^sentinel\.pqkey\/1\|ML-DSA-65\|sha256:[0-9a-f]{64}\|owner:4XB5Fr1j\w+\|agents:981-989$/);
    expect(Buffer.byteLength(s) + 2).toBeLessThanOrEqual(256);
    expect(agentRange([1696])).toBe('1696');
    expect(agentRange([5, 9])).toBe('5,9');
  });
  it('the key signs the statement, and the signature binds that exact statement and key', () => {
    const k = keysFromSeed(randomSeedHex());
    const s = bindingStatement({ alg: 'ML-DSA-65', publicKeyHex: k.publicKeyHex, owner: OWNER, agents: [981] });
    const sig = signPossession(k.secretKey, s);
    expect(verifyPossession(k.publicKeyHex, s, sig)).toBe(true);
    expect(verifyPossession(k.publicKeyHex, s.replace('981', '982'), sig)).toBe(false);
    expect(verifyPossession(keysFromSeed(randomSeedHex()).publicKeyHex, s, sig)).toBe(false);
  });
  it('reads token ids from cards/registry.json', () => {
    expect(agentIdsFrom({ judge: { tokenId: 982 }, gateway: { tokenId: 981 }, junk: 'x' })).toEqual([981, 982]);
    expect(agentIdsFrom(null)).toEqual([]);
  });
});

describe('quantum readiness of another agent', () => {
  const wk = { format: 'agent-keys/v1', keys: [{ alg: 'ML-DSA-65', publicKey: 'aa', use: 'sign', agents: [981, 982], binding: { chain: 'concordium:testnet', tx: 'ab'.repeat(32) } }, { alg: 'Ed25519', publicKey: 'bb', use: 'sign', agents: [981, 982] }] };
  it('is ready when the well-known file lists a post-quantum key for this agent, hybrid with a classical one', () => {
    const r = readinessFrom(981, {}, wk);
    expect(r).toMatchObject({ ready: true, alg: 'ML-DSA-65', source: 'well-known', hybrid: true, bindingTx: 'ab'.repeat(32), scored: false });
  });
  it('a key listed for other agents on the same origin does not count', () => {
    expect(readinessFrom(1696, {}, wk).ready).toBe(false);
  });
  it('finds a post-quantum key declared inside the card itself, and ignores classical-only cards', () => {
    expect(readinessFrom(7, { name: 'x', signing: { keys: [{ alg: 'SLH-DSA-SHA2-128s', publicKey: 'cc' }] } }, null)).toMatchObject({ ready: true, alg: 'SLH-DSA-SHA2-128s', source: 'card', hybrid: false });
    expect(readinessFrom(7, { keys: [{ alg: 'Ed25519', publicKey: 'dd' }] }, null).ready).toBe(false);
  });
  it('says unknown, without throwing, when there is no card or it cannot be fetched', async () => {
    expect((await quantumReadiness(1, null)).ready).toBeNull();
    expect((await quantumReadiness(1, 'http://127.0.0.1/card.json')).ready).toBeNull();
    const fakeFetch = (async () => new Response('nope', { status: 404 })) as typeof fetch;
    expect((await quantumReadiness(1, 'https://1.1.1.1/card.json', { fetch: fakeFetch })).ready).toBeNull();
  });
});
