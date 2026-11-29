import { intOption, type ProbeCommand } from "../cli";
import { probeAlternate } from "../probes/alternate";

export const options: ProbeCommand["options"] = {
  "target-tokens": { type: "string" },
  switches: { type: "string" },
  "max-tokens": { type: "string" },
};

const SEED = 1;

/** Assumption P0-13: two 30,000-token conversations and 6 switches. Passes when every answer is correct. */
export const run: ProbeCommand["run"] = async (values, client, io) => {
  const targetTokens = intOption(values, "target-tokens", 30000, 1, 1_000_000);
  const switches = intOption(values, "switches", 6, 1, 100);
  const maxTokens = intOption(values, "max-tokens", 4096, 1, 1_000_000);
  const result = await probeAlternate(client, io.clock, { targetTokens, switches, seed: SEED, maxTokens });
  return { result, pass: result.allCorrect };
};
