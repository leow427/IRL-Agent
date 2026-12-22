/// <reference path="../../../client/src/text.d.ts" />
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { RELEASE_VERSION_FILES, type Run, type RunResult, spawnRun } from "@irl/shared";
import { opencodeName, updaterName } from "../../../client/src/home";
import { type InstallerDeps, run as runInstaller } from "../../../client/src/install";
import type { Pin } from "../../../client/src/setup";
import * as releases from "../../../release/test/support";
import { runSetup } from "../../src/cli/setup";
import { openDb } from "../../src/db/sqlite";
import { startService } from "../../src/main";
import { keyId } from "../../src/ops/backup";
import { type InstallDeps, installRelease } from "../../src/ops/install-release";
import { restoreDatabase } from "../../src/ops/restore";
import { answers, readHealth, runWatchdog } from "../../src/ops/watchdog";
import { system32 } from "../../src/ops/windows";
import { fakeInstaller, INSTALLER_PATH, missing, oneLiner } from "../support/bootstrap";
import { decrypted, encrypted } from "../support/fake-age";
import type { FakeClock } from "../support/fake-clock";
import { ADMINISTRATORS, CLOSED, fakeWindows } from "../support/fake-windows";
import { cleanupSetupFixtures, createFakeEngineStatus, createFakeProbe, createSetupFixture, createTestContext } from "../support/harness";
import { releaseRoot, sign, signerLine } from "../support/release";
import { TEST_DB } from "../support/test-db";
import { until } from "../support/wait";

// Processes, signatures and whole releases, on a loaded Windows runner.
const SLOW = 180_000;
const MINUTE = 60_000;

const cleanups: (() => unknown)[] = [];
beforeEach(() => {
  const logged = spyOn(console, "log").mockImplementation(() => {});
  cleanups.push(() => logged.mockRestore());
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupSetupFixtures();
});
afterAll(releases.removeTempFolder);

const skipped = releases.missing || missing;
test.skipIf(skipped !== "")(`a release is built, signed, published, installed, updated and rolled back, and a changed byte is refused${skipped && ` (skipped: ${skipped})`}`, async () => {
  const root = realpathSync.native(await releaseRoot("a", "b"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  // The key holder's machine. The pin is that of the fake archive.
  const ARCHIVE = "opencode archive";
  const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const pin: Pin = json(join(releases.ROOT, "client/pin.json"));
  for (const asset of Object.values(pin.opencode.assets)) asset.sha256 = releases.sha256(ARCHIVE);
  const repo = await releases.repository({
    files: {
      "client/pin.json": JSON.stringify({ ...pin, irl_version: "0.5.0" }),
      "release/allowed_signers": signerLine(root, "a") + signerLine(root, "b"),
      // Its schema is compared with that of the real database.
      "service/src/db/migrations.ts": readFileSync(join(releases.ROOT, "service/src/db/migrations.ts"), "utf8"),
    },
  });
  const installer = fakeInstaller(root);
  const build = async (version: string, key: string, program: (path: string) => Uint8Array | string | undefined) => {
    const dir = await releases.builder(repo.root, { program }).build();
    expect(basename(dir)).toBe(version);
    writeFileSync(join(dir, "release.txt.sig"), await sign(root, key, readFileSync(join(dir, "release.txt"))));
    return dir;
  };

  // The workstation, as the runbooks leave it before the first install.
  const lab = join(root, "lab");
  const at = (...parts: string[]) => join(lab, ...parts);
  const t = createTestContext({ install_dir: at("install") });
  cleanups.push(t.cleanup);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: t.app.fetch });
  cleanups.push(() => server.stop(true));
  const url = `http://127.0.0.1:${server.port}`;
  const w = fakeWindows();
  mkdirSync(lab);
  for (const name of ["config", "data", "secrets"]) {
    mkdirSync(at(name));
    w.access.set(at(name), { owner: ADMINISTRATORS, sddl: CLOSED });
  }
  const configPath = at("config", "service.config.json");
  writeFileSync(configPath, JSON.stringify({
    data_dir: at("data"),
    secrets_dir: at("secrets"),
    admin_dir: at("admin"),
    logs_dir: at("logs"),
    install_dir: at("install"),
    lab_time_zone: "America/Chicago",
    public_url: url,
    engine: { api_key_file: at("secrets", "engine-api-key"), upstream_model: "m" },
    model: { context_tokens: 1000, max_output_tokens: 100 },
    watchdog: { engine_task_name: "Basalt" },
    release: { allowed_signers_file: at("config", "allowed_signers") },
  }));
  writeFileSync(at("config", "allowed_signers"), signerLine(root, "a") + signerLine(root, "b"));
  openDb(at("data", "irl.db"), TEST_DB).close();
  writeFileSync(at("secrets", "student-id-key"), "ab".repeat(32));
  const deps: InstallDeps = {
    run: w.run,
    now: () => w.clock,
    sleep: async (ms) => void (w.clock += ms),
    readHealth: async () =>
      w.service?.state === "Running"
        ? { status: "ok", now: new Date(w.clock).toISOString(), started_at: new Date(w.startedAt!).toISOString(), model: "available", engine: null, maintenance: false }
        : null,
    portAnswers: async () => w.service?.state === "Running",
    installRoot: at("program"),
  };
  let out = "";
  const write = (text: string) => void (out += text);
  const publish = async (releaseDir: string, allowOlder = false) => {
    out = "";
    w.clock += MINUTE;
    expect(await installRelease({ configPath, releaseDir, allowOlder }, deps, write), out).toBe(0);
  };

  // A laptop. Starting an installer runs its code here, with the pin and the keys of the commit it was built from.
  const person = { work: join(root, "Person A"), temp: join(root, "temp files"), record: join(root, "record") };
  mkdirSync(person.work);
  mkdirSync(person.temp);
  const home = join(person.work, ".irl-agent");
  const printed: string[] = [];
  const laptop = (program: string): Omit<InstallerDeps, "home"> => ({
    pin: json(join(repo.root, "client/pin.json")),
    signers: readFileSync(join(repo.root, "release/allowed_signers"), "utf8"),
    program,
    check: spawnRun,
    fetch: async (req) => (req.url.startsWith("https://github.com/anomalyco/opencode/") ? new Response(ARCHIVE) : fetch(req)),
    prompt: async () => "",
    which: (name) => name,
    print: (line) => void printed.push(line),
    run: async (cmd, cwd) => {
      if (/irl-install(\.exe)?$/.test(cmd[0]!)) return runInstaller(laptop(cmd[0]!), cmd.slice(1));
      // Unpacks the archive. The other command is the one that changes PATH on Windows.
      if (/^(unzip|tar)$|tar\.exe$/.test(cmd[0]!)) writeFileSync(join(cwd ?? cmd.at(-1)!, opencodeName(process.platform)), "opencode");
      return 0;
    },
  });
  const update = (...args: string[]) => runInstaller(laptop(join(home, "bin", updaterName(process.platform))), args);
  const state = () => ({ ...json(join(home, "install.json")), config: readFileSync(join(home, "config/opencode.jsonc"), "utf8") });

  await publish(await build("0.5.0", "a", (path) => (path.endsWith(INSTALLER_PATH.slice("client/".length).replaceAll("/", process.platform === "win32" ? "\\" : "/")) ? installer : undefined)));
  const r = await oneLiner(url, person);
  expect(r.code, r.err).toBe(0);
  const args = readFileSync(person.record, "utf8").split(/\r?\n/);
  expect([args[0], args[2], args[4]]).toEqual(["--service", "--manifest", "--signature"]);
  const program = join(root, basename(INSTALLER_PATH));
  writeFileSync(program, new Uint8Array(await (await fetch(`${url}/install/releases/0.5.0/${INSTALLER_PATH}`)).arrayBuffer()));
  // The bootstrap has deleted its folder, so the stand-in's copies take the place of the two files.
  expect(await runInstaller(laptop(program), ["--service", args[1]!, "--manifest", `${person.record}.manifest`, "--signature", `${person.record}.manifest.sig`, "--home", home])).toBe(0);
  const first = state();
  expect(first).toMatchObject({ version: "0.5.0", service_url: url, previous: null });
  expect(readFileSync(join(home, "plugin/0.5.0/server.js"), "utf8")).toBe("built");

  for (const { path, key } of RELEASE_VERSION_FILES) repo.write(path, JSON.stringify({ ...json(join(repo.root, path)), [key]: "0.5.1" }));
  await releases.git(repo.root, ...repo.as, "commit", "-q", "-a", "-m", "The next release");
  await releases.git(repo.root, ...repo.as, "tag", "v0.5.1");
  await publish(await build("0.5.1", "b", () => undefined));

  const served = at("install", "releases/0.5.1/client/plugin/server.js");
  const whole = readFileSync(served);
  writeFileSync(served, whole.map((byte, i) => (i === 0 ? byte ^ 1 : byte)));
  await expect(update()).rejects.toThrow("client/plugin/server.js does not match the signed release. Nothing was changed.");
  expect(state()).toEqual(first);
  writeFileSync(served, whole);
  expect(await update()).toBe(0);
  expect(state()).toMatchObject({ version: "0.5.1", previous: { version: "0.5.0" } });
  expect(await update("--previous")).toBe(0);
  expect(state()).toEqual({ ...first, previous: { version: "0.5.1", opencode: pin.opencode.version } });
  expect(printed.at(-1)).toBe("IRL Agent is back on 0.5.0. Run irl-update to return to the newest release.");

  // The rollback of upgrades.md: the copy that the upgrade made, and the release that it kept.
  const copy = /kept for 30 days in (.+)\.\n/.exec(out)![1]!;
  w.service!.state = "Stopped";
  expect(await restoreDatabase({ configPath, from: copy }, deps, write), out).toBe(0);
  expect(w.service!.start).toBe("Disabled");
  await publish(at("program", "releases", "0.5.0"), true);
  expect(out).toContain("Release 0.5.0 is installed, and the service irl-agent is running.");
  expect(out).toContain("Laptops keep getting release 0.5.1 of the client.");
  expect(await update()).toBe(0);
  expect(state().version).toBe("0.5.1");
}, SLOW);

/** A folder as `init` leaves it, with a configuration that `change` adds to. */
async function setUp(change: (dir: string) => object) {
  const f = createSetupFixture();
  const save = (o: object) => writeFileSync(f.configPath, JSON.stringify({ ...JSON.parse(readFileSync(f.configPath, "utf8")), ...o }));
  save(change(f.dir));
  expect(await runSetup(["init", "--config", f.configPath], f.io), f.output()).toBe(0);
  return { ...f, save };
}

type Service = Awaited<ReturnType<typeof startService>>;
async function start(configPath: string, clock: FakeClock, o: Parameters<typeof startService>[1]): Promise<Service> {
  const service = await startService(configPath, { clock, db: TEST_DB, readStatus: createFakeEngineStatus().read, readDisk: async () => ({ bavail: 1, blocks: 1 }), ...o });
  cleanups.push(() => service.stop());
  return service;
}

/** Sends one request to the service, as a device or as a browser. */
async function send(service: Service, method: string, path: string, o: { key?: string; cookie?: string; body?: object } = {}) {
  const base = `http://127.0.0.1:${service.port}`;
  const headers: Record<string, string> = { ...(o.key && { authorization: `Bearer ${o.key}` }), ...(o.cookie && { cookie: o.cookie }), ...(method === "POST" && !o.body && { origin: base }), ...(o.body && { "content-type": "application/json" }) };
  const res = await fetch(base + path, { method, headers, body: o.body && JSON.stringify(o.body), redirect: "manual" });
  return { status: res.status, cookie: res.headers.get("set-cookie")?.split(";")[0], text: await res.text() };
}
const answer = (r: { status: number; text: string }, status: number) => {
  expect(r.status, r.text).toBe(status);
  return JSON.parse(r.text);
};
const enroll = async (service: Service, code: string) =>
  answer(await send(service, "POST", "/api/device/enroll", { body: { student_id: "0000000", code, device_name: "Laptop", platform: "windows" } }), 201).device_key as string;

/** Creates the admin Person A with the setup command. Returns the one-time code. */
async function createAdmin(f: Awaited<ReturnType<typeof setUp>>): Promise<string> {
  f.answers.push("0000000");
  expect(await runSetup(["create-admin", "--config", f.configPath, "--name", "Person A"], f.io), f.output()).toBe(0);
  return /One-time code for account 1: (\S+)/.exec(f.output())![1]!;
}

test("a backup of one machine restores on another, where the admin's device works and the manager's browser and link do not", async () => {
  const old = await setUp((dir) => ({ backup: { destination_dir: join(dir, "backups"), recipients: ["age1pq1qqqq"] } }));
  mkdirSync(join(old.dir, "backups"));
  // 2:30 AM in the lab, so that no nightly backup is due.
  old.clock.advance(17.5 * 60 * MINUTE);
  const code = await createAdmin(old);
  const age: Run = async (_, args, o) => (writeFileSync(args.at(-1)!, encrypted(o!.stdin!)), { status: 0, stdout: "", stderr: "" });
  const before = await start(old.configPath, old.clock, { probe: createFakeProbe().probe, run: age });
  const key = await enroll(before, code);
  const links = [];
  for (const name of ["Person B", "Person C"]) links.push(answer(await send(before, "POST", "/api/admin/viewers", { key, body: { name } }), 201).path as string);
  const [used, unused] = links as [string, string];
  const { cookie } = await send(before, "POST", used);
  expect((await send(before, "GET", "/dashboard", { cookie })).status).toBe(200);
  expect((await send(before, "GET", unused)).status).toBe(200);
  const { file } = answer(await send(before, "POST", "/api/admin/backup/run", { key }), 200);
  before.stop();

  // The new machine has a student ID key of its own.
  const now = await setUp((dir) => {
    mkdirSync(join(dir, "config"));
    mkdirSync(join(dir, "admin", "restore"), { recursive: true });
    return { admin_dir: join(dir, "admin") };
  });
  const configPath = join(now.dir, "config", "service.config.json");
  writeFileSync(configPath, readFileSync(now.configPath));
  const id = keyId(Buffer.from(readFileSync(join(old.dir, "secrets", "student-id-key"), "utf8"), "hex"));
  expect(readdirSync(join(old.dir, "backups")).sort()).toEqual([file, `irl-keys-${id}.age`]);
  const [from, keys] = [file, `irl-keys-${id}.age`].map((name) => {
    const to = join(now.dir, "admin", "restore", name);
    writeFileSync(to, decrypted(readFileSync(join(old.dir, "backups", name))));
    return to;
  }) as [string, string];
  const w = fakeWindows();
  for (const name of ["config", "data", "secrets", "admin"]) w.access.set(join(now.dir, name), { owner: ADMINISTRATORS, sddl: CLOSED });
  let out = "";
  const deps: InstallDeps = { run: w.run, now: () => old.clock.now(), sleep: async () => {}, readHealth: async () => null, portAnswers: async () => false, installRoot: join(now.dir, "program") };
  expect(await restoreDatabase({ configPath, from, keys }, deps, (text) => void (out += text)), out).toBe(0);

  const after = await start(configPath, old.clock, { probe: createFakeProbe().probe });
  expect(answer(await send(after, "GET", "/api/client/me", { key }), 200).user).toMatchObject({ display_name: "Person A", role: "admin" });
  const refused = await send(after, "GET", "/dashboard", { cookie });
  expect([refused.status, refused.text]).toEqual([401, expect.stringContaining("This browser is not signed in")]);
  for (const method of ["GET", "POST"]) expect((await send(after, method, unused)).status).toBe(404);
  expect(answer(await send(after, "GET", "/api/admin/viewers", { key }), 200).viewers).toMatchObject([
    { name: "Person B", browsers: 0, link_expires_at: null },
    { name: "Person C", browsers: 0, link_expires_at: null },
  ]);
  expect(answer(await send(after, "GET", "/api/admin/audit/verify", { key }), 200)).toMatchObject({ ok: true });
  // The student ID is found again, so the restored key is the one that its hash was made with.
  const next = answer(await send(after, "POST", "/api/admin/users/1/codes", { key }), 200).code;
  await enroll(after, next);
}, SLOW);

test("the watchdog leaves a crash to the service's wake, restarts an engine that hangs, and does nothing during maintenance", async () => {
  // Basalt, which loads the model for 220 seconds when it starts or when a request wakes it.
  const basalt = { state: "loaded" as "loaded" | "loading" | "unloaded" | "hung" | "stopped", loads: 0 };
  let waiting: (() => void)[] = [];
  const load = () => {
    basalt.state = "loading";
    basalt.loads++;
    f.clock.setTimeout(() => {
      basalt.state = "loaded";
      for (const done of waiting.splice(0)) done();
    }, 220_000);
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/v1/models" && basalt.state !== "hung") return Response.json({ data: [{ id: "fake-model", status: { value: basalt.state } }] });
      if (basalt.state === "unloaded") load();
      await new Promise<void>((done) => (waiting.push(done), req.signal.addEventListener("abort", () => done(), { once: true })));
      return Response.json({});
    },
  });
  cleanups.push(() => server.stop(true));
  const f = await setUp((dir) => {
    mkdirSync(join(dir, "admin"));
    return {
      admin_dir: join(dir, "admin"),
      watchdog: { engine_task_name: "Basalt" },
      engine: { base_url: `http://127.0.0.1:${server.port}`, api_key_file: join(dir, "secrets", "engine.key"), upstream_model: "fake-model" },
    };
  });
  const code = await createAdmin(f);
  const service = await start(f.configPath, f.clock, { run: async () => ({ status: 0, stdout: "", stderr: "" }) });
  // The watchdog reads the port from the same file.
  f.save({ listen: { host: "127.0.0.1", port: 0, health_port: service.healthPort } });
  const key = await enroll(service, code);

  /** Lets the service run, second by second, and each probe end before the next second. */
  const seconds = async (n: number) => {
    const timers = (delay: number) => f.clock.timerDelays().filter((d) => d === delay).length;
    for (let i = 0; i < n; i++) {
      f.clock.advance(1000);
      // The heartbeat and the next probe, or the time limit of a probe that gets no answer.
      await until(() => timers(5000) === 2 || (basalt.state === "hung" && timers(3000) === 1));
    }
  };
  const programs: string[] = [];
  const run: Run = async (cmd, args): Promise<RunResult> => {
    programs.push(`${basename(cmd.replaceAll("\\", "/"), ".exe")} ${args.slice(0, 2).join(" ")}`);
    if (cmd === system32("taskkill.exe")) {
      basalt.state = "stopped";
      for (const done of waiting.splice(0)) done();
    }
    if (cmd === system32("schtasks.exe") && args[0] === "/Run") load();
    return { status: 0, stdout: "", stderr: "" };
  };
  const errors: string[] = [];
  const minutes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await seconds(60);
      const watchdog = { run, now: () => f.clock.now(), uptimeMs: () => 24 * 60 * MINUTE, sleep: (ms: number) => seconds(ms / 1000), readHealth, answers, error: (message: string) => void errors.push(message) };
      expect(await runWatchdog(f.configPath, watchdog), errors.join()).toBe(0);
    }
    return programs.splice(0);
  };
  const watchdogState = () => JSON.parse(readFileSync(join(f.dir, "admin", "watchdog", "state.json"), "utf8"));
  const maintenance = async (on: boolean) => void answer(await send(service, "PUT", "/api/admin/maintenance/mode", { key, body: { on } }), 200);

  expect(await minutes(1)).toEqual([]);
  expect(watchdogState().seen).toBe("loaded");

  basalt.state = "unloaded";
  expect(await minutes(3)).toEqual([]);
  expect([watchdogState().seen, basalt.loads]).toEqual(["loading", 1]);
  expect(await minutes(2)).toEqual([]);
  expect([watchdogState().seen, basalt.state]).toEqual(["loaded", "loaded"]);

  await maintenance(true);
  basalt.state = "hung";
  expect(await minutes(5)).toEqual([]);
  expect(watchdogState().seen).toBe("maintenance");

  await maintenance(false);
  expect(await minutes(2)).toEqual(["schtasks /Query /TN", "schtasks /End /TN", "taskkill /F /T", "netstat -ano -p", "schtasks /Run /TN", "eventcreate /L APPLICATION"]);
  expect(await minutes(5)).toEqual([]);
  expect([watchdogState().seen, basalt.loads, (await readHealth(service.healthPort))?.model]).toEqual(["loaded", 2, "available"]);
}, SLOW);
