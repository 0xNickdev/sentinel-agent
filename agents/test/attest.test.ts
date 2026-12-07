import { describe, expect, it } from 'vitest';
import { classicalKeyFromSeed, keysFromSeed, randomSeedHex, signVerdict, signVerdictClassical, verifyVerdict, verifyVerdictClassical, verifyVerdictHybrid } from '../src/attest.js';

const v = { mint: 'Bo9jh3wsmcC2AjakLWzNmKJ3SgtZmXEcSaW7L2FAvUsU', verdict: 'RUGGED', riskScore: 88, at: 1_700_000_000, attestation: { digest: 'c9'.repeat(32) } };

describe('post-quantum attestation (ML-DSA-65)', () => {
  it('signs and verifies, and keys are deterministic from the seed', () => {
    const seed = randomSeedHex();
    const k1 = keysFromSeed(seed), k2 = keysFromSeed(seed);
    expect(k1.publicKeyHex).toBe(k2.publicKeyHex);
    const sig = signVerdict(k1, v);
    expect(sig.alg).toBe('ML-DSA-65');
    expect(verifyVerdict(v, sig)).toBe(true);
    expect(verifyVerdict(v, sig, k1.publicKeyHex)).toBe(true);
  });
  it('rejects a tampered verdict, a wrong key and a malformed signature', () => {
    const keys = keysFromSeed(randomSeedHex());
    const sig = signVerdict(keys, v);
    expect(verifyVerdict({ ...v, verdict: 'SAFE' }, sig)).toBe(false);
    expect(verifyVerdict({ ...v, riskScore: 10 }, sig)).toBe(false);
    expect(verifyVerdict(v, sig, keysFromSeed(randomSeedHex()).publicKeyHex)).toBe(false);
    expect(verifyVerdict(v, { ...sig, signature: sig.signature.slice(0, 100) })).toBe(false);
    expect(verifyVerdict(v, { ...sig, alg: 'Ed25519' as 'ML-DSA-65' })).toBe(false);
  });
  it('refuses a seed of the wrong length', () => {
    expect(() => keysFromSeed('abcd')).toThrow(/32 bytes/);
  });
  it('hybrid: Ed25519 over the same message, and the pair verifies only when both halves do', () => {
    const pqKeys = keysFromSeed(randomSeedHex()), ed = classicalKeyFromSeed(randomSeedHex());
    // A Solana keypair seed gives the same public key Solana derives (RFC 8032 test vector 1).
    expect(classicalKeyFromSeed('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60').publicKeyHex).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
    const pq = signVerdict(pqKeys, v), classical = signVerdictClassical(ed, v);
    expect(classical.alg).toBe('Ed25519');
    expect(verifyVerdictClassical(v, classical, ed.publicKeyHex)).toBe(true);
    expect(verifyVerdictHybrid(v, pq, classical, { pq: pqKeys.publicKeyHex, classical: ed.publicKeyHex })).toBe(true);
    expect(verifyVerdictHybrid({ ...v, riskScore: 10 }, pq, classical)).toBe(false);
    expect(verifyVerdictHybrid(v, pq, { ...classical, signature: '00'.repeat(64) })).toBe(false);
    expect(verifyVerdictHybrid(v, { ...pq, signature: (pq.signature[0] === '0' ? '1' : '0') + pq.signature.slice(1) }, classical)).toBe(false);
    expect(verifyVerdictClassical(v, classical, classicalKeyFromSeed(randomSeedHex()).publicKeyHex)).toBe(false);
    expect(verifyVerdictClassical(v, { ...classical, publicKey: 'zz' })).toBe(false);
  });
});
