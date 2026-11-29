import { intOption, UsageError, type CliIo, type OptionValues, type ProbeCommand } from "../cli";
import { seedCheck, sendMarkers, type PlainAbortOutcome } from "../markers/markers";

export const options: ProbeCommand["options"] = {
  "seed-env": { type: "string" },
  "per-path": { type: "string" },
  "first-index": { type: "string" },
};

const MIN_SEED_CHARS = 16;

/** The marker seed, read only from the variable `--seed-env` names, then its check code on stderr. The messages never quote the seed. */
export function readSeed(values: OptionValues, io: CliIo): string {
  const name = values["seed-env"];
  if (typeof name !== "string") throw new UsageError("--seed-env is required");
  const seed = io.env[name];
  if (seed === undefined || seed.length < MIN_SEED_CHARS) throw new UsageError(`the variable named by --seed-env must hold a seed of at least ${MIN_SEED_CHARS} characters`);
  io.stderr(`seed check: ${seedCheck(seed)}`);
  return seed;
}

export function requireOut(values: OptionValues): void {
  if (typeof values.out !== "string") throw new UsageError("--out is required");
}

/** Sends markers down every path. Passes when every request got HTTP 200, except plain-aborted, which passes only when our own abort cancelled it. */
export const run: ProbeCommand["run"] = async (values, client, io) => {
  const seed = readSeed(values, io);
  const perPath = intOption(values, "per-path", 4, 1, 1000);
  const firstIndex = intOption(values, "first-index", 0, 0, 1_000_000);
  const cleanAborts = new Set<number>();
  const onPlainAborted = (index: number, outcome: PlainAbortOutcome) => {
    if (outcome === "clean") cleanAborts.add(index);
    else io.stderr(`plain-aborted marker ${index}: ${outcome}`);
  };
  const result = await sendMarkers(client, { seed, perPath, firstIndex, onPlainAborted, clock: io.clock, sleep: io.sleep });
  const failed = result.sent.filter((s) => (s.path === "plain-aborted" ? !(s.status === null && cleanAborts.has(s.index)) : s.status !== 200)).length;
  if (failed > 0) io.stderr(`error: markers failed: ${failed} of ${result.sent.length} requests did not get HTTP 200 or, for plain-aborted, a clean abort`);
  return { result, pass: failed === 0 };
};
