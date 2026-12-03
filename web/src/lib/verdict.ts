import type { Band, Verdict } from "./api";

/** Band → the word on the stamp. CLEAN white, RISKY outlined red, DANGER and RUGGED solid red. */
export const WORD: Record<Band, string> = { SAFE: "CLEAN", CAUTION: "RISKY", DANGER: "DANGER", RUGGED: "RUGGED" };

/**
 * Each agent's token in the Concordium Agent Registry (concordium/cards/registry.json). Read from here, not from the
 * stored finding: verdicts sealed before 18 Nov 2026 carry ids shifted by one place.
 */
export const REGISTRY_ID: Record<string, number> = { gateway: 981, judge: 982, holders: 983, snipers: 984, funding: 985, creator: 986, contract: 987, market: 988, flows: 989 };

export const isHot = (v: Pick<Verdict, "verdict">) => v.verdict === "DANGER" || v.verdict === "RUGGED";

/** Records written before the structured judge lack some fields; fill them so one renderer serves every record. */
export const normalise = (raw: Verdict): Verdict => ({
  ...raw,
  headline: raw.headline ?? "", decisive: raw.decisive ?? "", action: raw.action ?? "",
  cleanSignals: raw.cleanSignals ?? [], whatWouldChange: raw.whatWouldChange ?? [], scorecard: raw.scorecard ?? [],
  advocate: raw.advocate ?? null, rebuttal: raw.rebuttal ?? null, timeline: raw.timeline ?? [],
  topReasons: raw.topReasons ?? [], vetoes: raw.vetoes ?? [], flags: raw.flags ?? [], findings: raw.findings ?? [],
  outcomes: raw.outcomes ?? [],
});
