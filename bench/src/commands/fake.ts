import { intOption, type CliIo, type OptionValues, type ProbeCommand } from "../cli";
import { startFakeModelServer } from "../fake/server";

export const options: ProbeCommand["options"] = { port: { type: "string" }, "busy-status": { type: "string" } };

export const DEFAULT_PORT = 8090;

/** The example body of ARCHITECTURE.md section 7.2. */
const BUSY_BODY = {
  error: {
    code: "machine_busy",
    message: "The machine is in use until 3:00 PM. You are 1st in line.",
    details: { free_at: "2026-12-01T21:00:00Z", queue_position: 1 },
  },
};

/** Serves until `io.interrupt` aborts; prints only the listening address and `request <count> -> <status>`. */
export async function run(values: OptionValues, io: CliIo): Promise<number> {
  const port = intOption(values, "port", DEFAULT_PORT, 0, 65535);
  const busy = values["busy-status"] === undefined ? null : intOption(values, "busy-status", 0, 400, 599);
  const server = await startFakeModelServer({
    port,
    keepRequests: false,
    script: (_req, index) => {
      io.stdout(`request ${index + 1} -> ${busy ?? 200}`);
      return busy === null ? { kind: "text", content: "fake reply" } : { kind: "error", status: busy, body: BUSY_BODY };
    },
  });
  io.stdout(`fake model server listening on ${server.url}`);
  await new Promise<void>((resolve) => {
    if (io.interrupt?.aborted) resolve();
    io.interrupt?.addEventListener("abort", () => resolve(), { once: true });
  });
  await server.stop();
  return 0;
}
