import type { Hono } from "hono";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig, type ServiceConfig } from "../../src/config";
import type { ServiceContext } from "../../src/context";
import { createUpstreamSlot } from "../../src/gateway/upstream";
import { createApp, type AppEnv } from "../../src/http/app";
import { insertDevice, type DeviceRow } from "../../src/identity/devices";
import { createEnrollmentLimiter } from "../../src/identity/enrollment";
import { createUser, setRequireCode, type Role, type UserRow } from "../../src/identity/users";
import { createLogger } from "../../src/log";
import { installSharing } from "../../src/scheduler/index";
import type { EngineState, Probe, Wake } from "../../src/scheduler/model-monitor";
import { installTurns } from "../../src/scheduler/turns";
import { createSettings } from "../../src/settings";
import type { EngineReading, EngineStatusReader } from "../../src/telemetry/engine-status";
import { installTelemetry } from "../../src/telemetry/index";
import { FakeClock } from "./fake-clock";
import { openTestDb } from "./test-db";

const BASE_CONFIG = {
  listen: { host: "127.0.0.1", port: 0, health_port: 0 },
  data_dir: "<data-dir>",
  secrets_dir: "<secrets-dir>",
  lab_time_zone: "America/Chicago",
  engine: { base_url: "http://127.0.0.1:8080", api_key_file: "<secrets-dir>/engine.key", upstream_model: "fake-model" },
  model: { public_name: "irl", context_tokens: 32768, max_output_tokens: 4096 },
};

/** The fake engine key the gateway sends upstream in tests. */
export const TEST_ENGINE_KEY = "test-engine-key-0001";

/** Fixed so test hashes are reproducible. */
export const TEST_STUDENT_ID_KEY = new Uint8Array(32).fill(1);

/**
 * A service context on a fresh test database (or the given one, for a restart), a FakeClock and an in-memory log, with
 * sharing and telemetry installed and started as startService does, on a fake model probe and a fake engine status.
 * `background` (off by default) starts the heartbeat, the model monitor and the hardware sampler.
 */
export function createTestContext(
  overrides?: Partial<ServiceConfig>,
  opts?: { testDb?: ReturnType<typeof openTestDb>; clock?: FakeClock; background?: boolean; wake?: Wake },
): {
  ctx: ServiceContext;
  clock: FakeClock;
  logLines: string[];
  app: Hono<AppEnv>;
  probe: FakeProbe;
  engineStatus: FakeEngineStatus;
  cleanup(): void;
} {
  const { db, dir, cleanup } = opts?.testDb ?? openTestDb();
  const clock = opts?.clock ?? new FakeClock();
  const logLines: string[] = [];
  const config = parseConfig({ ...BASE_CONFIG, data_dir: dir, secrets_dir: dir, ...overrides });
  const ctx: ServiceContext = installTurns({
    config,
    db,
    clock,
    log: createLogger((l) => logLines.push(l), clock),
    settings: createSettings(db, clock),
    studentIdKey: TEST_STUDENT_ID_KEY,
    enrollmentLimiter: createEnrollmentLimiter(),
    hooks: { userDisabled: [] },
    // Never the configured address: bun test runs on the workstation, where the real engine listens. Tests swap in a fake.
    engine: { chat: () => Promise.reject(new Error("no fake engine in this test")) },
    upstreamSlot: createUpstreamSlot(() => ctx.settings.get("machine.capacity")),
  });
  const probe = createFakeProbe();
  const sharing = installSharing(ctx, { probe: probe.probe, wake: opts?.wake, background: opts?.background ?? false });
  sharing.start();
  const engineStatus = createFakeEngineStatus();
  const telemetry = installTelemetry(ctx, { read: engineStatus.read, background: opts?.background ?? false });
  telemetry.start();
  return {
    ctx,
    clock,
    logLines,
    app: createApp(ctx),
    probe,
    engineStatus,
    cleanup() {
      telemetry.stop();
      sharing.stop();
      cleanup();
    },
  };
}

/** Sends one request through the app in memory, with no network. */
export function call(
  app: Hono<AppEnv>,
  method: string,
  path: string,
  opts: { key?: string; body?: unknown; rawBody?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.key !== undefined) headers.authorization = `Bearer ${opts.key}`;
  let body: string | undefined = opts.rawBody;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["content-type"] ??= "application/json";
  }
  return Promise.resolve(app.request(path, { method, headers, body, signal: opts.signal }));
}

/** An active account created through createUser by setup; student ID 0000000 unless given. */
export function seedUser(
  ctx: ServiceContext,
  opts: { role?: Role; studentId?: string; requireCode?: boolean; displayName?: string } = {},
): UserRow {
  const user = createUser(ctx, { displayName: opts.displayName ?? "Test Person", studentId: opts.studentId ?? "0000000", role: opts.role ?? "staff" }, { kind: "setup" });
  return opts.requireCode ? setRequireCode(ctx, user.id, true, { kind: "setup" }) : user;
}

/** A device for an account, enrolled without a code unless withCode is set; first-day limits apply as in insertDevice. */
export function seedDevice(ctx: ServiceContext, userId: number, opts: { withCode?: boolean; name?: string } = {}): { device: DeviceRow; key: string } {
  return insertDevice(ctx, { userId, name: opts.name ?? "Test laptop", platform: "macos", withCode: opts.withCode ?? false });
}

const setupDirs = new Set<string>();

/**
 * A config file in a fresh temporary directory, with data and secrets directories that init creates, and an io for
 * runSetup: elevated, a FakeClock, readLine answers taken from `answers`, written text collected.
 */
export function createSetupFixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-setup-")));
  setupDirs.add(dir);
  const configPath = join(dir, "config.json");
  const secrets = join(dir, "secrets");
  const config = { ...BASE_CONFIG, data_dir: join(dir, "data"), secrets_dir: secrets, engine: { ...BASE_CONFIG.engine, api_key_file: join(secrets, "engine.key") } };
  writeFileSync(configPath, JSON.stringify(config));
  const clock = new FakeClock();
  const answers: string[] = [];
  const prompts: string[] = [];
  let out: string[] = [];
  const io = {
    readLine: async (prompt: string) => {
      prompts.push(prompt);
      return answers.shift() ?? "";
    },
    write: (text: string) => void out.push(text),
    isElevated: () => true,
    clock,
  };
  return { dir, configPath, clock, io, answers, prompts, output: () => out.join(""), clearOutput: () => void (out = []) };
}

/** Removes every setup fixture directory; use in afterEach. */
export function cleanupSetupFixtures(): void {
  for (const dir of setupDirs) rmSync(dir, { recursive: true, force: true });
  setupDirs.clear();
}

/** A model probe the test flips between up and down; up by default. */
export interface FakeProbe {
  probe: Probe;
  /** Loaded, or unreachable when false. */
  setUp(up: boolean): void;
  setState(state: EngineState): void;
  calls(): number;
}

export function createFakeProbe(): FakeProbe {
  let state: EngineState = "loaded";
  let calls = 0;
  return {
    probe: async () => {
      calls++;
      return state;
    },
    setUp: (up) => void (state = up ? "loaded" : "unreachable"),
    setState: (value) => void (state = value),
    calls: () => calls,
  };
}

/** The reading createFakeEngineStatus answers until the test sets another. */
export const TEST_ENGINE_READING: EngineReading = {
  gpuName: "Test GPU",
  gpuUtilPct: 40,
  vramUsedMib: 20_000,
  vramTotalMib: 24_576,
  gpuTempC: 60,
  gpuPowerW: 250,
  ramUsedGib: 30,
  ramTotalGib: 64,
  engineVersion: "0.0.0-test",
};

/** An engine status the test controls. "hang" settles only when the read is aborted. */
export interface FakeEngineStatus {
  read: EngineStatusReader;
  set(r: EngineReading | "fail" | "hang"): void;
  reads(): number;
}

export function createFakeEngineStatus(): FakeEngineStatus {
  let next: EngineReading | "fail" | "hang" = TEST_ENGINE_READING;
  let reads = 0;
  return {
    read: async (signal) => {
      reads++;
      if (next === "hang") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
      if (next === "fail") throw new Error("no engine status");
      return next;
    },
    set: (r) => void (next = r),
    reads: () => reads,
  };
}
