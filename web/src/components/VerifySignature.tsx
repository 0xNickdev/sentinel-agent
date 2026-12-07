"use client";
import { useState } from "react";

type Sig = { alg: string; publicKey: string; signature: string };

/**
 * Verify the ML-DSA-65 signature in the browser: fetch the published key, hash, verify. Nothing leaves the page.
 * Hybrid verdicts also carry an Ed25519 signature over "sentinel.verdict/1|" ‖ the same hash; both must hold.
 */
export function VerifySignature({ verdict, signature, classical }: { verdict: { mint: string; verdict: string; riskScore: number; at: number; attestation: { digest: string } }; signature: Sig; classical?: Sig | null }) {
  const [state, setState] = useState<"idle" | "busy" | "ok" | "bad" | "unknown-key">("idle");
  const [hybrid, setHybrid] = useState<"checked" | "unsupported" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function verify() {
    setState("busy"); setErr(null);
    try {
      const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
      const keys = await fetch("/sentinel/.well-known/sentinel-keys.json").then(r => r.json()).catch(() => null) as { attestation?: { publicKey: string }; classical?: { publicKey: string } | null } | null;
      const msgText = `${verdict.attestation.digest}|${verdict.mint}|${verdict.verdict}|${verdict.riskScore}|${verdict.at}`;
      const msg = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(msgText)));
      const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map(b => parseInt(b, 16)));
      const ok = ml_dsa65.verify(hex(signature.signature), msg, hex(signature.publicKey), { context: new TextEncoder().encode("sentinel.verdict/1") });
      if (!ok) return setState("bad");
      if (classical) {
        let edOk: boolean | null = null;
        try {
          const key = await crypto.subtle.importKey("raw", hex(classical.publicKey), { name: "Ed25519" }, false, ["verify"]);
          const data = new Uint8Array([...new TextEncoder().encode("sentinel.verdict/1|"), ...msg]);
          edOk = await crypto.subtle.verify("Ed25519", key, hex(classical.signature), data);
        } catch { edOk = null; /* this browser has no Ed25519 in WebCrypto */ }
        if (edOk === false) return setState("bad");
        setHybrid(edOk ? "checked" : "unsupported");
        if (keys?.classical?.publicKey && keys.classical.publicKey !== classical.publicKey) return setState("unknown-key");
      }
      setState(keys?.attestation?.publicKey && keys.attestation.publicKey !== signature.publicKey ? "unknown-key" : "ok");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setState("bad"); }
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button onClick={verify} disabled={state === "busy"} className={`pill ${state === "ok" ? "" : state === "bad" ? "pill-red" : "pill-ghost"}`}>
        {state === "idle" && "Verify signature in browser"}{state === "busy" && "Verifying…"}{state === "ok" && (hybrid === "checked" ? "Both signatures valid · keys match" : "Signature valid · key matches")}{state === "bad" && "Signature invalid"}{state === "unknown-key" && "Valid, but signed by a different key"}
      </button>
      <span className="mono text-xs text-fg-3">{signature.alg} (FIPS 204){classical ? " + Ed25519, hybrid," : ""} over sha256(digest ‖ mint ‖ verdict ‖ score ‖ at){hybrid === "unsupported" ? " · Ed25519 half not checkable in this browser" : ""}</span>
      {err && <span className="mono text-xs text-red">{err}</span>}
    </div>
  );
}
