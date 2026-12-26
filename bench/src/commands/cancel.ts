import { intOption, UsageError, type ProbeCommand } from "../cli";
import { probeCancel, type CancelProbeResult } from "../probes/cancel";

export const options: ProbeCommand["options"] = {
  "non-stream": { type: "boolean" },
  "limit-s": { type: "string" },
  "abort-after-ms": { type: "string" },
  runs: { type: "string" },
};

/** How often the active count is read after the abort. */
const POLL_MS = 100;

export const run: ProbeCommand["run"] = async (values, client, io) => {
  const limitS = values["limit-s"] === undefined ? 5 : Number(values["limit-s"]); // Assumption P0-09
  if (!Number.isFinite(limitS) || limitS <= 0) throw new UsageError("--limit-s must be a positive number");
  const abortAfterMs = intOption(values, "abort-after-ms", 3000, 0, 600_000);
  const runs = intOption(values, "runs", 5, 1, 100);
  // The probe cannot tell its own request from another one in the active count.
  if ((await client.activeRequests()) > 0) throw new Error("the engine is working on another request, so the probe cannot tell when its own stops");
  const results: CancelProbeResult[] = [];
  for (let i = 0; i < runs; i++) {
    results.push(await probeCancel(client, io.clock, { stream: values["non-stream"] !== true, abortAfterMs, limitS, pollMs: POLL_MS, sleep: io.sleep }));
  }
  const pass = results.every((r) => r.pass);
  return { result: { pass, runs: results }, pass };
};
