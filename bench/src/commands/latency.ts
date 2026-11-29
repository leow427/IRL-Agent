import { intOption, UsageError, type ProbeCommand } from "../cli";
import { probeLatency } from "../probes/latency";

export const options: ProbeCommand["options"] = {
  "target-tokens": { type: "string" },
  runs: { type: "string" },
  "limit-s": { type: "string" },
};

/** Assumption P0-04: 30,000 ± 2% prompt tokens, 3 runs. The conversation filler is fixed; each run's nonce is fresh. */
const TOLERANCE = 0.02;
const SEED = 1;

export const run: ProbeCommand["run"] = async (values, client, io) => {
  const limitS = values["limit-s"] === undefined ? 10 : Number(values["limit-s"]);
  if (!Number.isFinite(limitS) || limitS <= 0) throw new UsageError("--limit-s must be a positive number");
  const targetTokens = intOption(values, "target-tokens", 30000, 1, 1_000_000);
  const runs = intOption(values, "runs", 3, 1, 100);
  const result = await probeLatency(client, io.clock, { targetTokens, runs, limitS, tolerance: TOLERANCE, seed: SEED });
  return { result, pass: result.pass };
};
