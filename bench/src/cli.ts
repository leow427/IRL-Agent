import { parseArgs } from "node:util";
import { systemClock, type Clock } from "./measure/clock";
import { createEngineClient, type EngineClient } from "./engine/client";
import * as alternate from "./commands/alternate";
import * as cancel from "./commands/cancel";
import * as fake from "./commands/fake";
import * as latency from "./commands/latency";
import * as markers from "./commands/markers";
import * as scan from "./commands/scan";
import * as usage from "./commands/usage";

export interface CliIo {
  env: Record<string, string | undefined>;
  stdout(line: string): void;
  stderr(line: string): void;
  writeJson(path: string, value: unknown): Promise<void>;
  clock: Clock;
  sleep(ms: number): Promise<void>;
  /** Aborted when the user interrupts; long-running commands (`fake`) stop and return then. */
  interrupt?: AbortSignal;
}

/** A bad command line. Its message must never echo an argument's value. */
export class UsageError extends Error {}

export type OptionValues = Record<string, string | string[] | boolean | undefined>;

/** A probe command: its own options, and a run that returns a JSON-safe result and whether it passed (null: no criterion). */
export interface ProbeCommand {
  options: Record<string, { type: "string" | "boolean"; multiple?: boolean }>;
  run(values: OptionValues, client: EngineClient, io: CliIo): Promise<{ result: unknown; pass: boolean | null }>;
}

const USAGE = `usage: bench <command> [options]

commands:
  usage                         V-03: token counts on plain and streamed replies
  cancel [--non-stream] [--limit-s 5] [--abort-after-ms 3000] [--runs 5]
                                V-04: generation stops after the client disconnects
  latency [--target-tokens 30000] [--runs 3] [--limit-s 10]
                                time-to-first-token baseline on cold long conversations
  alternate [--target-tokens 30000] [--switches 6] [--max-tokens 4096]
                                V-18: two long conversations alternated; answers and switch delay
  markers --seed-env <name> [--per-path 4] [--first-index 0]
                                V-15: send seed-derived markers down every request path
  scan --seed-env <name> --count <n> [--since <ISO>] [--root <dir>]... [--file <path>]... --out <file>
                                V-15: search files for markers 0..n-1; --root requires --since
  fake [--port 8090] [--busy-status <n>]
                                fake model server; runs until interrupted

The marker seed (16 characters or more) is read only from the variable --seed-env names.

common options for usage, cancel, latency, alternate and markers:
  --base-url <url>              default http://127.0.0.1:8080
  --api-key-env <name>          variable that holds the API key; default ENGINE_API_KEY; unset means no key
  --out <path>                  also write the JSON result to this file`;

export const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

const COMMON = { "base-url": { type: "string" }, "api-key-env": { type: "string" }, out: { type: "string" } } as const;
const PROBES: Record<string, ProbeCommand> = { usage, cancel, latency, alternate, markers };

/** Parses with `strict`, never letting a value (a misplaced key or prompt) into the error message. */
export function parse(args: string[], options: ProbeCommand["options"]): OptionValues {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: false }).values as OptionValues;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") throw new UsageError("this command takes no positional arguments");
    if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" || code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw new UsageError((e as Error).message);
    throw new UsageError("invalid arguments");
  }
}

/** An integer option within [min, max], or `fallback` when absent. */
export function intOption(values: OptionValues, name: string, fallback: number, min: number, max: number): number {
  const v = values[name];
  if (v === undefined) return fallback;
  const n = Number(v);
  if (typeof v !== "string" || !/^-?\d+$/.test(v) || n < min || n > max) throw new UsageError(`--${name} must be an integer from ${min} to ${max}`);
  return n;
}

export async function main(argv: string[], io: CliIo): Promise<number> {
  const [name, ...args] = argv;
  try {
    if (name === "fake") return await fake.run(parse(args, fake.options), io);
    let values: OptionValues;
    let outcome: { result: unknown; pass: boolean | null };
    if (name === "scan") {
      // Reads only local files, so it takes no upstream options.
      values = parse(args, scan.options);
      outcome = await scan.run(values, io);
    } else {
      const probe = name === undefined ? undefined : PROBES[name];
      if (!probe) throw new UsageError(name === undefined ? "no command given" : "unknown command");
      values = parse(args, { ...COMMON, ...probe.options });
      const keyVar = (values["api-key-env"] as string | undefined) ?? "ENGINE_API_KEY";
      const client = createEngineClient({ baseUrl: (values["base-url"] as string | undefined) ?? DEFAULT_BASE_URL, apiKey: io.env[keyVar] || null });
      outcome = await probe.run(values, client, io);
    }
    const { result, pass } = outcome;
    io.stdout(JSON.stringify(result));
    if (typeof values.out === "string") await io.writeJson(values.out, result);
    return pass === false ? 1 : 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.stderr(`error: ${e.message}`);
      io.stderr(USAGE);
    } else {
      // Our own and the client's errors carry statuses and codes only, never body text.
      io.stderr(`error: ${e instanceof Error ? e.message : "unexpected failure"}`);
    }
    return 2;
  }
}

if (import.meta.main) {
  const interrupt = new AbortController();
  const command = Bun.argv[2];
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.once(sig, () => (command === "fake" ? interrupt.abort() : process.exit(130)));
  }
  process.exitCode = await main(Bun.argv.slice(2), {
    env: process.env,
    stdout: (l) => console.log(l),
    stderr: (l) => console.error(l),
    writeJson: async (path, value) => void (await Bun.write(path, `${JSON.stringify(value, null, 2)}\n`)),
    clock: systemClock,
    sleep: (ms) => Bun.sleep(ms),
    interrupt: interrupt.signal,
  });
}
