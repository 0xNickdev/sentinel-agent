// Post-quantum attestation of verdicts. The audit record on Concordium proves
// *when* a digest existed and *which account* submitted it; this signature
// proves the digest came from Sentinel's judge key, and stays verifiable
// offline, by anyone, even against a quantum adversary (ML-DSA-65, FIPS 204,
// via @noble/post-quantum). The Concordium account itself still signs with
// Ed25519: that is the chain's choice, not ours.
//
// Hybrid: when an Ed25519 key is configured (SENTINEL_SOLANA_KEY, the key bound to the
// ID-verified owner through the CIS-8 External Key Registry), each verdict carries a
// second, classical signature over the same message. Verifiers require both, so a
// verdict stays unforgeable as long as either scheme holds: ML-DSA if a flaw is found
// in the young lattice scheme, Ed25519 until a large quantum computer exists.
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

export const ATTEST_ALG = 'ML-DSA-65';
/** Domain separation so a verdict signature can never be replayed as something else. */
const CONTEXT = new TextEncoder().encode('sentinel.verdict/1');

export const CLASSICAL_ALG = 'Ed25519';

export interface ClassicalKey { publicKeyHex: string; privateKey: KeyObject }
export interface AttestationKeys { publicKeyHex: string; secretKey: Uint8Array; seedHex: string; classical?: ClassicalKey }

export interface Signature { alg: typeof ATTEST_ALG; publicKey: string; signature: string }
export interface ClassicalSignature { alg: typeof CLASSICAL_ALG; publicKey: string; signature: string }

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unhex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));

/** Deterministic keys from a 32-byte seed (hex). Keep the seed in .env as SENTINEL_PQ_SEED. */
export function keysFromSeed(seedHex: string): AttestationKeys {
  const seed = unhex(seedHex);
  if (seed.length !== 32) throw new Error('SENTINEL_PQ_SEED must be 32 bytes (64 hex chars)');
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return { publicKeyHex: hex(publicKey), secretKey, seedHex };
}

export const randomSeedHex = () => randomBytes(32).toString('hex');

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** Ed25519 key from a 32-byte seed (hex), the same encoding Solana keypairs use for their first half. */
export function classicalKeyFromSeed(seedHex: string): ClassicalKey {
  const seed = unhex(seedHex);
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes (64 hex chars)');
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
  return { privateKey, publicKeyHex: createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(SPKI_ED25519.length).toString('hex') };
}

/** Keys from the environment; a fresh ephemeral key in dev when none is configured (verifiable within the process lifetime only). */
export function keysFromEnv(): AttestationKeys & { ephemeral: boolean } {
  const seed = process.env.SENTINEL_PQ_SEED;
  const classicalSeed = process.env.SENTINEL_SOLANA_KEY;
  const classical = classicalSeed && /^[0-9a-f]{64}$/i.test(classicalSeed) ? { classical: classicalKeyFromSeed(classicalSeed) } : {};
  if (seed) return { ...keysFromSeed(seed), ...classical, ephemeral: false };
  return { ...keysFromSeed(randomSeedHex()), ephemeral: true };
}

/** What is signed: sha256 over (digest ‖ mint ‖ verdict ‖ riskScore ‖ at), so the signature binds the human-readable outcome too. */
export function attestationMessage(v: { mint: string; verdict: string; riskScore: number; at: number; attestation: { digest: string } }): Uint8Array {
  return new Uint8Array(createHash('sha256').update(`${v.attestation.digest}|${v.mint}|${v.verdict}|${v.riskScore}|${v.at}`).digest());
}

export function signVerdict(keys: AttestationKeys, v: Parameters<typeof attestationMessage>[0]): Signature {
  const sig = ml_dsa65.sign(attestationMessage(v), keys.secretKey, { context: CONTEXT });
  return { alg: ATTEST_ALG, publicKey: keys.publicKeyHex, signature: hex(sig) };
}

/** Ed25519 has no context parameter, so the domain tag is prefixed to the same 32-byte message. */
const classicalMessage = (v: Parameters<typeof attestationMessage>[0]) => Buffer.concat([Buffer.from(CONTEXT), Buffer.from('|'), attestationMessage(v)]);

export function signVerdictClassical(key: ClassicalKey, v: Parameters<typeof attestationMessage>[0]): ClassicalSignature {
  return { alg: CLASSICAL_ALG, publicKey: key.publicKeyHex, signature: hex(edSign(null, classicalMessage(v), key.privateKey)) };
}

export function verifyVerdictClassical(v: Parameters<typeof attestationMessage>[0], sig: ClassicalSignature, expectedPublicKeyHex?: string): boolean {
  if (sig.alg !== CLASSICAL_ALG || !/^[0-9a-f]{64}$/i.test(sig.publicKey)) return false;
  if (expectedPublicKeyHex && sig.publicKey !== expectedPublicKeyHex) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(sig.publicKey, 'hex')]), format: 'der', type: 'spki' });
    return edVerify(null, classicalMessage(v), key, Buffer.from(sig.signature, 'hex'));
  } catch { return false; }
}

/** Hybrid check: both signatures must verify. A verdict without the classical half fails here; use verifyVerdict for those. */
export function verifyVerdictHybrid(v: Parameters<typeof attestationMessage>[0], pq: Signature, classical: ClassicalSignature, expected: { pq?: string; classical?: string } = {}): boolean {
  return verifyVerdict(v, pq, expected.pq) && verifyVerdictClassical(v, classical, expected.classical);
}

export function verifyVerdict(v: Parameters<typeof attestationMessage>[0], sig: Signature, expectedPublicKeyHex?: string): boolean {
  if (sig.alg !== ATTEST_ALG) return false;
  if (expectedPublicKeyHex && sig.publicKey !== expectedPublicKeyHex) return false;
  try { return ml_dsa65.verify(unhex(sig.signature), attestationMessage(v), unhex(sig.publicKey), { context: CONTEXT }); } catch { return false; }
}
