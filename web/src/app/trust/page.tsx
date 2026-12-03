import { readFileSync } from "node:fs";
import { join } from "node:path";
import testnet from "@/data/registry-audit-testnet.json";
import { TrustView, type RegistryAudit } from "@/components/TrustView";

export const metadata = { title: "Sentinel · Should I pay this agent?" };

/** The mainnet audit is optional: read it at request/build time so a missing file never breaks the build. */
function loadMainnet(): RegistryAudit | null {
  try {
    return JSON.parse(readFileSync(join(process.cwd(), "src/data/registry-audit-mainnet.json"), "utf8")) as RegistryAudit;
  } catch { return null; }
}

export default function TrustPage() {
  return <TrustView testnet={testnet as unknown as RegistryAudit} mainnet={loadMainnet()} />;
}
