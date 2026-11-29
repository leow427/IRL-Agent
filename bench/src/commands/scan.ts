import { intOption, UsageError, type CliIo, type OptionValues, type ProbeCommand } from "../cli";
import { markerFor } from "../markers/markers";
import { sanitizePath, scanForMarkers, type ScanResult } from "../markers/scan";
import { readSeed, requireOut } from "./markers";

export const options: ProbeCommand["options"] = {
  "seed-env": { type: "string" },
  count: { type: "string" },
  since: { type: "string" },
  root: { type: "string", multiple: true },
  file: { type: "string", multiple: true },
  out: { type: "string" },
};

/** An explicit offset is required, so a local time cannot silently shift the cut-off. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Regenerates markers 0..count-1 from the seed and scans for them. Passes when nothing is found. */
export async function run(values: OptionValues, io: CliIo): Promise<{ result: ScanResult; pass: boolean }> {
  requireOut(values);
  const seed = readSeed(values, io);
  if (values.count === undefined) throw new UsageError("--count is required");
  const count = intOption(values, "count", 0, 1, 1_000_000);
  const roots = (values.root as string[] | undefined) ?? [];
  const files = (values.file as string[] | undefined) ?? [];
  if (roots.length === 0 && files.length === 0) throw new UsageError("give at least one --root or --file");
  let since: Date | null = null;
  if (typeof values.since === "string") {
    since = new Date(values.since);
    if (!ISO_WITH_ZONE.test(values.since) || Number.isNaN(since.getTime())) throw new UsageError("--since must be an ISO 8601 time with a zone, such as 2026-11-29T10:00:00Z");
  } else if (roots.length > 0) {
    throw new UsageError("--root requires --since");
  }
  const sanitize = (p: string) => sanitizePath(p, io.env);
  const markers = Array.from({ length: count }, (_, i) => markerFor(seed, i));
  const result = await scanForMarkers({ roots, files, since, markers, sanitize, onSkip: (p, reason) => io.stderr(`skipped ${sanitize(p)} (${reason})`) });
  return { result, pass: result.hits.length === 0 };
}
