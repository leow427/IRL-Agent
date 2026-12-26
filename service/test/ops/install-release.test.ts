import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, parse } from "node:path";
import { parseAllowedSigners, spawnRun } from "@irl/shared";
import { MIGRATIONS } from "../../src/db/migrations";
import * as sqlite from "../../src/db/sqlite";
import { type InstallDeps, installRelease, windowsInstallDeps } from "../../src/ops/install-release";
import { readInstalled, serviceSid } from "../../src/ops/windows-service";
import { ADMINISTRATORS, CLOSED, fakeWindows, OTHER, OTHER_NAME, PERSON, PERSON_NAME, SERVICE_SID } from "../support/fake-windows";
import { makeRelease, releaseRoot, sign, signerLine } from "../support/release";

const { openDb, openReadOnly } = sqlite;

let keys: string;
/** 0.5.0 trusts A and B, 0.5.1 replaces B by C, and 0.6.0 trusts the same as 0.5.1. A signs them all. */
const releases: Record<string, string> = {};
beforeAll(async () => {
  keys = realpathSync.native(await releaseRoot("a", "b", "c"));
  for (const [version, trusted, signer] of [["0.5.0", "ab", "a"], ["0.5.1", "ac", "a"], ["0.6.0", "ac", "a"], ["0.4.0", "ab", "b"]] as const) {
    const { releaseDir, manifest } = makeRelease(keys, version, {
      "service/winsw.exe": `winsw ${version}`,
      "service/irl-watchdog.exe": "watchdog",
      "client/plugin/server.js": `// ${version}`,
      "trust/allowed_signers": [...trusted].map((k) => signerLine(keys, k)).join(""),
    });
    writeFileSync(join(releaseDir, "release.txt"), manifest);
    writeFileSync(join(releaseDir, "release.txt.sig"), await sign(keys, signer, manifest));
    releases[version] = releaseDir;
  }
});
afterAll(() => rmSync(keys, { recursive: true, force: true }));

let root: string;
let w: ReturnType<typeof fakeWindows>;
let deps: InstallDeps;
let out: string;
let config: Record<string, unknown>;
const at = (...parts: string[]) => join(root, ...parts);
const configPath = () => at("config", "service.config.json");
const trust = () => readFileSync(at("config", "allowed_signers"), "utf8");
const keyLines = (names: string) => `${parseAllowedSigners([...names].map((k) => signerLine(keys, k)).join("")).join("\n")}\n`;
const record = () => JSON.parse(readFileSync(at("config", "folders.json"), "utf8"));
const copies = () => (existsSync(at("admin", "pre-upgrade")) ? readdirSync(at("admin", "pre-upgrade")) : []);
const installedReleases = () => readdirSync(at("program", "releases")).sort();
const writeConfig = () => writeFileSync(configPath(), JSON.stringify(config));

/** What the runbooks leave before the first run. */
function prepare() {
  w.service = null;
  w.access.clear();
  for (const name of ["config", "data", "secrets"]) {
    mkdirSync(at(name));
    w.access.set(at(name), { owner: ADMINISTRATORS, sddl: CLOSED });
  }
  writeConfig();
  writeFileSync(at("config", "allowed_signers"), keyLines("ab"));
  openDb(at("data", "irl.db"), { synchronous: "NORMAL" }).close();
}

beforeEach(() => {
  root = mkdtempSync(join(keys, "machine "));
  w = fakeWindows();
  out = "";
  config = {
    data_dir: at("data"),
    secrets_dir: at("secrets"),
    admin_dir: at("admin"),
    logs_dir: at("logs"),
    install_dir: at("install"),
    lab_time_zone: "America/Chicago",
    public_url: "https://irl.example.test",
    engine: { api_key_file: at("secrets", "engine-api-key"), upstream_model: "m" },
    model: { context_tokens: 1000, max_output_tokens: 100 },
    watchdog: { engine_task_name: "Basalt" },
    release: { allowed_signers_file: at("config", "allowed_signers") },
  };
  prepare();
  deps = {
    run: w.run,
    now: () => w.clock,
    sleep: async (ms) => void (w.clock += ms),
    readHealth: async () =>
      w.service?.state === "Running" && w.healthy
        ? { status: "ok", now: new Date(w.clock).toISOString(), started_at: new Date(w.startedAt!).toISOString(), model: "available", engine: null, maintenance: false }
        : null,
    portAnswers: async () => w.service?.state === "Running",
    installRoot: at("program"),
  };
});

/** Runs the command and returns what it changed in Windows. */
async function install(version: string, o: { older?: boolean; dir?: string; code?: 0 | 1 } = {}): Promise<string[]> {
  w.changes = [];
  out = "";
  w.clock += 60_000;
  const code = await installRelease({ configPath: configPath(), releaseDir: o.dir ?? releases[version]!, allowOlder: o.older ?? false }, deps, (text) => void (out += text));
  expect(code, out).toBe(o.code ?? 0);
  return w.changes;
}
/** Runs the command, which must fail with this text. */
async function refused(version: string, text: string | RegExp, o: { older?: boolean; dir?: string } = {}): Promise<string[]> {
  const changes = await install(version, { ...o, code: 1 });
  expect(out).toMatch(text);
  return changes;
}
const UPGRADE = ["config start= disabled", "stop", "config start= disabled obj= NT SERVICE\\irl-agent", "event source", "watchdog task", "config start= auto", "start"];

test("a task of Basalt that is missing or disabled is refused before the service is stopped", async () => {
  await install("0.5.0");
  w.tasks.set("Basalt", "<Task><Settings><Enabled>false</Enabled></Settings></Task>");
  expect(await refused("0.5.1", "is disabled or cannot be started on demand. Without it, the watchdog could not start Basalt again.")).toEqual([]);
  w.tasks.clear();
  expect(await refused("0.5.1", "Windows does not find the scheduled task that watchdog.engine_task_name names.")).toEqual([]);
  expect(w.service!.state).toBe("Running");
  expect(installedReleases()).toEqual(["0.5.0"]);
});

test("the service account's SID is the one Windows derives from the service's name", () => {
  expect(serviceSid("TrustedInstaller")).toBe("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
});

test("a first install closes the folders, copies the database, and starts the service last, under its own account", async () => {
  let copiedBefore = false;
  w.on = (change) => {
    if (change === "winsw install") copiedBefore = copies().length === 1;
    if (change === "create admin") expect(copies()).toEqual([]);
  };
  expect(await install("0.5.0")).toEqual([
    "access config with the service",
    "access data with the service",
    "access secrets with the service",
    "create admin",
    "create logs",
    "access logs with the service",
    "create install",
    "access install with the service",
    "winsw install",
    "config start= disabled obj= NT SERVICE\\irl-agent",
    "event source",
    "watchdog task",
    "config start= auto",
    "start",
  ]);
  expect(copiedBefore).toBe(true);
  expect(copies()[0]).toMatch(/^irl-none-to-0\.5\.0-\d{8}T\d{6}Z\.db$/);
  expect(w.service).toEqual({ state: "Running", start: "Auto", account: "NT SERVICE\\irl-agent" });
  const rights = (name: string) => w.access.get(at(name))!.sddl;
  const closed = "D:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)";
  expect(rights("admin")).toBe(closed);
  for (const name of ["config", "secrets", "install"]) expect(rights(name)).toBe(`${closed}(A;OICI;FR;;;${SERVICE_SID})`);
  for (const name of ["data", "logs"]) expect(rights(name)).toBe(`${closed}(A;OICI;0x1301bf;;;${SERVICE_SID})`);
  expect(readFileSync(at("install", "release.txt"), "utf8")).toContain("version 0.5.0\n");
  expect(out).toBe(
    `Release 0.5.0 is installed, and the service irl-agent is running.\nThe database from before is kept for 30 days in ${at("admin", "pre-upgrade", copies()[0]!)}.\n` +
      "Laptops get release 0.5.0 of the client from https://irl.example.test.\n",
  );
});

test("the WinSW file holds PA-302's values, with the paths escaped", async () => {
  mkdirSync(at("a & b"));
  config.logs_dir = at("a & b", "logs");
  writeConfig();
  await install("0.5.0");
  const xml = readFileSync(at("program", "winsw", "irl-agent.xml"), "utf8");
  expect(xml).toContain(`<executable>${at("program", "releases", "0.5.0", "service", "irl-service.exe")}</executable>`);
  expect(xml).toContain(`<arguments>--config &quot;${configPath()}&quot;</arguments>`);
  expect(xml).toContain(`<logpath>${at("a &amp; b", "logs")}</logpath>`);
  expect([...xml.matchAll(/delay="(.*)"/g)].map((m) => m[1])).toEqual(["10 sec", "30 sec", "60 sec"]);
  for (const line of ["<startmode>Manual</startmode>", "<resetfailure>1 hour</resetfailure>", "<stoptimeout>15 sec</stoptimeout>", '<log mode="roll-by-time">', "<pattern>yyyyMMdd</pattern>"]) expect(xml).toContain(line);
  expect(xml).not.toContain("serviceaccount");
  expect(readFileSync(at("program", "winsw", "irl-agent.exe"), "utf8")).toBe("winsw 0.5.0");
  expect(readInstalled(at("program"))).toEqual({ version: "0.5.0", configPath: configPath() });
});

test("an upgrade stops the service before it copies the database, changes no permission, and keeps one earlier release", async () => {
  await install("0.5.0");
  w.pending = 3;
  w.on = (change) => void expect(copies().length, change).toBe(["config start= disabled", "stop"].includes(change) ? 1 : 2);
  expect(await install("0.5.1")).toEqual(UPGRADE);
  expect(copies().some((name) => name.startsWith("irl-0.5.0-to-0.5.1-"))).toBe(true);
  expect(installedReleases()).toEqual(["0.5.0", "0.5.1"]);
  w.on = () => {};
  await install("0.6.0");
  expect(installedReleases()).toEqual(["0.5.1", "0.6.0"]);
  expect(record()).toMatchObject({ service_started: true, release: "0.6.0", previous: "0.5.1", trusted: "0.6.0" });
});

test("the same release again restarts the service, without a copy or a change of permissions", async () => {
  await install("0.5.0");
  const before = record();
  expect(await install("0.5.0")).toEqual(UPGRADE);
  expect(copies()).toHaveLength(1);
  expect(record()).toEqual(before);
});

test("a folder that the configuration gains later is created, and the others keep their permissions", async () => {
  await install("0.5.0");
  config.backup = { destination_dir: at("backups"), recipients: ["age1pq1qqq"] };
  writeConfig();
  expect((await install("0.5.0")).filter((c) => /^(access|create)/.test(c))).toEqual(["create backups", "access backups with the service"]);
});

test("a configuration without a part it needs, or with folders in the wrong place, is refused before anything", async () => {
  const good = { ...config };
  for (const name of ["admin_dir", "logs_dir", "install_dir", "public_url", "watchdog"]) {
    config = { ...good, [name]: undefined };
    writeConfig();
    expect(await refused("0.5.0", `lacks ${name}.`)).toEqual([]);
  }
  for (const [change, text] of [
    [{ release: undefined }, "lacks release.allowed_signers_file."],
    [{ engine: { api_key_file: at("other", "key"), upstream_model: "m" } }, "must lie in secrets_dir"],
    [{ logs_dir: at("program", "logs") }, "must not overlap the program folder"],
  ] as const) {
    config = { ...good, ...change };
    writeConfig();
    expect(await refused("0.5.0", text)).toEqual([]);
  }
  expect(existsSync(at("program"))).toBe(false);
});

test("Review Focus 1: a folder of another account is refused, and so is one this command did not create", async () => {
  w.access.set(at("data"), { owner: SERVICE_SID, sddl: CLOSED });
  expect(await refused("0.5.0", /data_dir: .* belongs to another account/)).toEqual([]);
  w.access.set(at("data"), { owner: ADMINISTRATORS, sddl: CLOSED });
  mkdirSync(at("logs"));
  expect(await refused("0.5.0", /logs_dir: .* exists already/)).toEqual([]);
  rmSync(at("logs"), { recursive: true });
  await install("0.5.0");
  mkdirSync(at("backups"));
  config.backup = { destination_dir: at("backups"), recipients: ["age1pq1qqq"] };
  writeConfig();
  expect(await refused("0.5.0", /backup\.destination_dir: .* exists already/)).toEqual([]);
  expect(w.service?.state).toBe("Running");
  // Once the service has run, this holds for the folders of the runbooks too.
  delete config.backup;
  mkdirSync(at("data-2"));
  w.access.set(at("data-2"), { owner: ADMINISTRATORS, sddl: CLOSED });
  config.data_dir = at("data-2");
  writeConfig();
  expect(await refused("0.5.0", /data_dir: .*cannot move .* Put the old value back/)).toEqual([]);
  // Nor is a folder asked for that does not exist yet.
  rmSync(at("data-2"), { recursive: true });
  expect(await refused("0.5.0", /data_dir: .*cannot move .* Put the old value back/)).toEqual([]);
  config.data_dir = at("data");
  writeConfig();
  await install("0.5.0");
});

test("a folder from the runbooks that others can use is refused, so no shared folder loses its permissions", async () => {
  w.access.set(at("config"), { owner: ADMINISTRATORS, sddl: "D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;0x1200a9;;;BU)" });
  expect(await refused("0.5.0", "only Administrators and SYSTEM may have permissions")).toEqual([]);
  w.access.set(at("config"), { owner: ADMINISTRATORS, sddl: CLOSED.replace("D:PAI", "D:AI") });
  expect(await refused("0.5.0", "only Administrators and SYSTEM may have permissions")).toEqual([]);
  // A run that was cut short before it noted the folder leaves the entry of the service account.
  w.access.set(at("config"), { owner: ADMINISTRATORS, sddl: `${CLOSED}(A;OICI;FR;;;${SERVICE_SID})` });
  await install("0.5.0");
});

/** A junction on Windows, which needs no rights there. */
const link = (target: string, path: string) => symlinkSync(target, path, "junction");

test("Review Focus 1: a junction at a managed folder, or above it, is refused before anything changes", async () => {
  renameSync(at("data"), at("elsewhere"));
  link(at("elsewhere"), at("data"));
  expect(await refused("0.5.0", /data_dir: .* may be a link/)).toEqual([]);
  rmSync(at("data"));
  renameSync(at("elsewhere"), at("data"));
  mkdirSync(at("real"));
  link(at("real"), at("linked"));
  config.logs_dir = at("linked", "logs");
  writeConfig();
  expect(await refused("0.5.0", /logs_dir: .* may be a link/)).toEqual([]);
});

test("Review Focus 1: a data folder that becomes a junction when the service stops is not followed", async () => {
  await install("0.5.0");
  w.on = (change) => {
    if (change !== "stop") return;
    renameSync(at("data"), at("elsewhere"));
    link(at("elsewhere"), at("data"));
  };
  expect(await refused("0.5.1", /data_dir: .* may be a link/)).toEqual(["config start= disabled", "stop"]);
  expect(copies()).toHaveLength(1);
});

test("Review Focus 1: a database file with a second name, or a folder in its place, is not read", async () => {
  linkSync(at("data", "irl.db"), at("second"));
  await refused("0.5.0", "irl.db must be an ordinary file with one name");
  rmSync(at("second"));
  mkdirSync(at("data", "irl.db-journal"));
  await refused("0.5.0", "irl.db-journal must be an ordinary file with one name");
});

test("a new folder that another program wrote into first is refused", async () => {
  w.on = (change) => {
    if (change === "create admin") return void w.access.set(at("admin"), { owner: ADMINISTRATORS, sddl: CLOSED });
    if (change !== "create logs") return;
    mkdirSync(at("logs"));
    w.access.set(at("logs"), { owner: ADMINISTRATORS, sddl: CLOSED });
    writeFileSync(at("logs", "planted"), "");
  };
  const changes = await refused("0.5.0", "another program made the folder");
  expect(changes).not.toContain("access logs with the service");
  w.on = () => {};
  await refused("0.5.0", "another program wrote into the new folder");
  rmSync(at("logs"), { recursive: true });
  await install("0.5.0");
});

test("Review Focus 1: a new folder that another account made in between is refused, and deleting it is enough", async () => {
  const open = CLOSED.replace("D:PAI", "D:AI");
  for (const access of [{ owner: OTHER, sddl: CLOSED }, { owner: PERSON, sddl: CLOSED }, { owner: ADMINISTRATORS, sddl: open }]) {
    w.on = (change) => {
      if (change !== "create admin") return;
      mkdirSync(at("admin"));
      w.access.set(at("admin"), access);
    };
    expect((await refused("0.5.0", /admin_dir: .*(belongs to another account|another program made the folder)/)).at(-1)).toBe("create admin");
    w.on = () => {};
    // The record says `creating`, and what it names is still not used.
    expect(await refused("0.5.0", /admin_dir: .*(belongs to another account|delete the folder)/)).toEqual([]);
    rmSync(at("admin"), { recursive: true });
    w.access.delete(at("admin"));
  }
  w.on = (change) => {
    if (change === "create admin") link(at("data"), at("admin"));
  };
  await refused("0.5.0", "may be a link");
  w.on = () => {};
  rmSync(at("admin"));
  await install("0.5.0");
});

test("Review Focus 1: a folder above a managed folder may belong only to an administrator or to Windows", async () => {
  mkdirSync(at("shared"));
  config.logs_dir = at("shared", "logs");
  writeConfig();
  w.access.set(at("shared"), { owner: OTHER, sddl: CLOSED });
  expect(await refused("0.5.0", `shared belongs to another account (${OTHER_NAME}), so it is not used.`)).toEqual([]);
  // TrustedInstaller owns the root of the system drive, but no folder that the runbooks make.
  w.access.set(at("shared"), { owner: serviceSid("TrustedInstaller"), sddl: CLOSED });
  await install("0.5.0");
  w.access.set(at("data"), { owner: serviceSid("TrustedInstaller"), sddl: CLOSED });
  expect(await refused("0.5.0", /data_dir: .* belongs to another account/)).toEqual([]);
});

test("Review Focus 1: a folder above a managed folder that another account can replace is refused", async () => {
  mkdirSync(at("shared"));
  config.logs_dir = at("shared", "logs");
  writeConfig();
  const set = (dir: string, ...entries: string[]) => w.access.set(dir, { owner: ADMINISTRATORS, sddl: `D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;SY)${entries.join("")}` });
  // Modify, as folders below the root of a second drive inherit it, and each right alone.
  for (const entry of ["(A;OICIID;0x1301bf;;;AU)", "(A;;0x10000;;;BU)", "(A;;0x40;;;BU)", "(A;;0x40000;;;BU)", "(A;;0x80000;;;BU)", "(A;;0x10000000;;;BU)", `(A;;0x1301bf;;;${SERVICE_SID})`]) {
    set(at("shared"), entry);
    expect(await refused("0.5.0", /The folder above logs_dir: .*shared can be replaced by another account \(S-1-5-.*directly below C:\\ProgramData/), entry).toEqual([]);
  }
  set(at("shared"), `(A;;0x10000;;;${OTHER})`);
  expect(await refused("0.5.0", `shared can be replaced by another account (${OTHER_NAME}).`)).toEqual([]);
  // Nobody can delete the root of a drive, but whoever may delete what lies in it can replace a folder there.
  const drive = parse(root).root;
  set(at("shared"));
  set(drive, "(A;;0x1f01ff;;;AU)");
  expect(await refused("0.5.0", "can be replaced by another account")).toEqual([]);
  set(drive, "(A;OICI;0x1301bf;;;AU)");
  // What C:\ProgramData passes on, what it gives the owner of a new folder, and full control for the person who runs this.
  set(at("shared"), "(A;OICIID;0x1200a9;;;BU)(A;CIID;0x116;;;BU)", "(A;OICIIOID;0x10000000;;;CO)", `(A;ID;FA;;;${PERSON})`);
  await install("0.5.0");
});

test("Review Focus 1: the service account has exactly the rights of each setting", async () => {
  // Two settings were swapped in a first run that did not finish, and are corrected now.
  [config.admin_dir, config.logs_dir] = [config.logs_dir, config.admin_dir];
  writeConfig();
  w.on = (change) => (change === "winsw install" ? 5 : undefined);
  await install("0.5.0", { code: 1 });
  w.on = () => {};
  [config.admin_dir, config.logs_dir] = [config.logs_dir, config.admin_dir];
  writeConfig();
  expect(await refused("0.5.0", /admin_dir: .* only Administrators and SYSTEM with full control\. It also lets in S-1-5-80-[\d-]+\. If the setting was changed, put the old value back/)).toEqual([]);
  // The same for a folder whose set-up was cut short.
  const r = record();
  r.folders = Object.fromEntries(Object.entries(r.folders).map(([dir, state]) => [dir, dir.toLowerCase() === at("admin").toLowerCase() ? "creating" : state]));
  writeFileSync(at("config", "folders.json"), JSON.stringify(r));
  expect(await refused("0.5.0", /admin_dir: .* was not made by this command/)).toEqual([]);
});

test("an entry that Explorer added to a folder in use is named, with the repair", async () => {
  await install("0.5.0");
  const { owner, sddl } = w.access.get(at("logs"))!;
  w.access.set(at("logs"), { owner, sddl: `${sddl}(A;OICI;FA;;;${PERSON})` });
  expect(await refused("0.5.1", `and the service account with Modify. It also lets in ${PERSON_NAME}.`)).toEqual([]);
  expect(out).toContain('"Repairing a folder that is already set up" in docs/runbooks/workstation-install.md');
  expect(w.service?.state).toBe("Running");
  w.access.set(at("logs"), { owner, sddl });
  await install("0.5.1");
});

test("Review Focus 1: a new folder that the service account can already use is refused", async () => {
  w.on = (change) => {
    if (change !== "create admin") return;
    mkdirSync(at("admin"));
    w.access.set(at("admin"), { owner: ADMINISTRATORS, sddl: `${CLOSED}(A;OICI;0x1301bf;;;${SERVICE_SID})` });
  };
  expect((await refused("0.5.0", "another program made the folder")).at(-1)).toBe("create admin");
});

test("Review Focus 1: a data folder that is swapped just before the database is opened is not read", async () => {
  const real = sqlite.openReadOnly;
  const queries: string[] = [];
  const spy = spyOn(sqlite, "openReadOnly").mockImplementation((path) => {
    renameSync(at("data"), at("elsewhere"));
    link(at("elsewhere"), at("data"));
    const db = real(path);
    return { ...db, get: (sql, ...p) => (queries.push(sql), db.get(sql, ...p)), all: (sql, ...p) => (queries.push(sql), db.all(sql, ...p)) };
  });
  try {
    await refused("0.5.0", /data_dir: .* may be a link/);
  } finally {
    spy.mockRestore();
  }
  expect(queries).toEqual([]);
  // Nothing holds the file open.
  rmSync(at("elsewhere"), { recursive: true });
});

test("after going back to the foreground service, the next move copies the database again", async () => {
  await install("0.5.0");
  // What the runbook asks for before a second attempt.
  rmSync(at("program", "winsw", "irl-agent.xml"));
  await install("0.5.0");
  expect(copies().filter((name) => name.startsWith("irl-none-to-0.5.0-"))).toHaveLength(2);
});

test("a second attempt after going back names the foreground service as the way back, and keeps the trusted keys", async () => {
  await install("0.5.0");
  await install("0.5.1");
  rmSync(at("program", "winsw", "irl-agent.xml"));
  // The second run finds the new release in place, and only the record says that it never came up.
  for (const step of ["watchdog task", "start"]) {
    w.on = (change) => (change === step ? 5 : undefined);
    await install("0.5.0", { code: 1 });
    expect(out, step).toContain('"Going back to the foreground service"');
    expect(out, step).toContain(at("admin", "pre-upgrade", copies().filter((name) => name.startsWith("irl-none-to-0.5.0-")).sort().at(-1)!));
    expect(out, step).not.toContain("To go back to release");
  }
  expect(record()).toMatchObject({ trusted: "0.5.1", release: null, previous: null });
  expect(trust()).toBe(keyLines("ac"));
});

test("a failure after the switch says that the new release is in place, and how to go back", async () => {
  await install("0.5.0");
  for (const step of ["event source", "watchdog task", "start"]) {
    w.on = (change) => (change === step ? 5 : undefined);
    await install("0.5.1", { code: 1 });
    expect(out, step).toContain("Release 0.5.1 is in place. Correct the cause and run the same command again. To go back to release 0.5.0, follow docs/runbooks/upgrades.md.");
    // Also in a later run, which makes no copy of its own.
    expect(out, step).toContain(at("admin", "pre-upgrade", copies().find((name) => name.startsWith("irl-0.5.0-to-0.5.1-"))!));
    expect(out, step).not.toContain("installed release again");
  }
});

test("a bad signature or a changed, missing or interrupted file leaves no release folder", async () => {
  const bad = (change: (dir: string) => void) => {
    const dir = mkdtempSync(at("bad "));
    cpSync(releases["0.5.0"]!, dir, { recursive: true });
    change(dir);
    return dir;
  };
  const none = () => expect(installedReleases()).toEqual([]);
  const manifest = (dir: string) => join(dir, "release.txt");
  expect(await refused("0.5.0", "not signed by a key", { dir: bad((d) => writeFileSync(manifest(d), readFileSync(manifest(d), "utf8").replace("commit 0", "commit 1"))) })).toEqual([]);
  none();
  await refused("0.5.0", "service/irl-service.exe does not match the signed release", { dir: bad((d) => writeFileSync(join(d, "service/irl-service.exe"), "changed")) });
  none();
  await refused("0.5.0", "service/winsw.exe cannot be read", { dir: bad((d) => rmSync(join(d, "service/winsw.exe"))) });
  none();
  writeFileSync(at("config", "allowed_signers"), keyLines("c"));
  await refused("0.5.0", "not signed by a key");
  none();
  writeFileSync(at("config", "allowed_signers"), keyLines("ab"));
  // What a run that was cut short leaves.
  mkdirSync(at("program", "releases", "0.5.0.partial", "service"), { recursive: true });
  writeFileSync(at("program", "releases", "0.5.0.partial", "service", "extra.dll"), "");
  await install("0.5.0");
  expect(installedReleases()).toEqual(["0.5.0"]);
  expect(existsSync(at("program", "releases", "0.5.0", "service", "extra.dll"))).toBe(false);
});

test("an installed release that was damaged, or another build of it, is refused", async () => {
  await install("0.5.0");
  const other = mkdtempSync(at("other "));
  cpSync(releases["0.5.0"]!, other, { recursive: true });
  writeFileSync(join(other, "release.txt"), readFileSync(join(other, "release.txt"), "utf8").replace("commit 0", "commit 1"));
  expect(await refused("0.5.0", "Another build of release 0.5.0", { dir: other })).toEqual([]);
  writeFileSync(at("program", "releases", "0.5.0", "service", "irl-service.exe"), "changed");
  expect(await refused("0.5.0", "is damaged: service/irl-service.exe")).toEqual([]);
});

test("a run that stops at any step is finished by the same command", async () => {
  const steps = await install("0.5.0");
  for (const [i, step] of steps.entries()) {
    // The machine as it was before the first run, apart from the copied release, whose signature takes a moment to check.
    for (const name of ["admin", "config", "data", "install", "logs", "program/winsw", "secrets"]) rmSync(at(name), { recursive: true, force: true });
    prepare();
    w.on = (change) => (change === step && w.changes.length === i + 1 ? 5 : undefined);
    await install("0.5.0", { code: 1 });
    expect(out, step).toContain("run the same command again");
    expect(w.service?.state ?? "Stopped", step).toBe("Stopped");
    w.on = () => {};
    await install("0.5.0");
    expect(w.service, step).toEqual({ state: "Running", start: "Auto", account: "NT SERVICE\\irl-agent" });
    expect(Object.values(record().folders), step).toEqual(Array(6).fill("ready"));
    for (const name of ["config", "data", "secrets", "logs", "install"]) expect(w.access.get(at(name))!.sddl, step).toContain(SERVICE_SID);
  }
  // A whole install for every step is slow on the Windows runner.
}, 30_000);

test("an upgrade that stops after the switch is finished by the same command, with its keys and one copy", async () => {
  for (const step of ["config start= disabled obj= NT SERVICE\\irl-agent", "event source"]) {
    await install("0.5.0", { older: true });
    const before = copies().length;
    const r = record();
    writeFileSync(at("config", "folders.json"), JSON.stringify({ ...r, trusted: "0.5.0", release: "0.5.0", previous: null }));
    writeFileSync(at("config", "allowed_signers"), keyLines("ab"));
    w.on = (change) => (change === step ? 5 : undefined);
    w.service!.account = "LocalSystem";
    await install("0.5.1", { code: 1 });
    expect(w.service).toMatchObject({ state: "Stopped", start: "Disabled" });
    w.on = () => {};
    await install("0.5.1");
    expect(trust(), step).toBe(keyLines("ac"));
    expect(copies(), step).toHaveLength(before + 1);
    expect(record(), step).toMatchObject({ release: "0.5.1", previous: "0.5.0", trusted: "0.5.1" });
  }
});

test("a new folder whose rights were set just before a run was cut short is not changed once the service may have used it", async () => {
  await install("0.5.0");
  const r = record();
  const name = Object.keys(r.folders).find((dir) => dir.endsWith("logs"))!;
  writeFileSync(at("config", "folders.json"), JSON.stringify({ ...r, folders: { ...r.folders, [name]: "creating" } }));
  writeFileSync(at("logs", "irl-agent_20261220.out.log"), "");
  expect(await install("0.5.0")).toEqual(UPGRADE);
  expect(record()).toEqual(r);
});

test("an installed service without the record is refused", async () => {
  await install("0.5.0");
  rmSync(at("config", "folders.json"));
  expect(await refused("0.5.0", "folders.json does not exist")).toEqual([]);
  // Also when only the files of WinSW are left.
  w.service = null;
  expect(await refused("0.5.0", "folders.json does not exist")).toEqual([]);
});

test("a missing or empty database is refused before the installed release changes, and none is created", async () => {
  await install("0.5.0");
  const file = at("data", "irl.db");
  const withoutTables = () => {
    rmSync(file);
    const db = new Database(file);
    db.run("PRAGMA journal_mode = WAL");
    db.close();
  };
  for (const make of [() => rmSync(file), () => writeFileSync(file, ""), withoutTables]) {
    make();
    const size = existsSync(file) ? statSync(file).size : null;
    await refused("0.5.1", "is missing or empty");
    expect(existsSync(file) ? statSync(file).size : null).toBe(size);
    expect(readInstalled(at("program"))?.version).toBe("0.5.0");
    expect(copies().length).toBe(1);
  }
});

test("an older release needs --allow-older, and a database that is not newer than it", async () => {
  await install("0.5.1");
  expect(await refused("0.5.0", "Release 0.5.0 is older than the installed release 0.5.1")).toEqual([]);
  expect(installedReleases()).toEqual(["0.5.1"]);
  const db = openDb(at("data", "irl.db"));
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  db.close();
  mkdirSync(at("admin", "pre-upgrade"), { recursive: true });
  for (const name of ["irl-0.5.0-to-0.5.1-20261201T000000Z.db", "irl-0.5.0-to-0.6.0-20261101T000000Z.db"]) writeFileSync(at("admin", "pre-upgrade", name), "");
  expect(await refused("0.5.0", "The database is newer than this release. Restore the pre-upgrade copy first: ", { older: true })).toEqual(["config start= disabled", "stop"]);
  expect(out).toContain(at("admin", "pre-upgrade", "irl-0.5.0-to-0.5.1-20261201T000000Z.db"));
  // The newer release is still the one that would start, and it would migrate the restored copy again.
  const again = "Correct the cause and run the same command again. Do not start the service irl-agent by hand before that.\n";
  expect(out).toEndWith(again);
  expect(out).not.toContain("Start-Service");
  // A failure before the service is stopped says the same, because the runbook has stopped it already.
  rmSync(at("config", "allowed_signers"));
  expect(await refused("0.5.0", "release.allowed_signers_file cannot be used. ENOENT", { older: true })).toEqual([]);
  expect(out).toEndWith(again);
});

test("a rollback works after a key was replaced, and keeps the newer trust file and the newer client", async () => {
  // 0.4.0 is signed by key B, which 0.5.1 replaces.
  await install("0.4.0");
  expect(trust()).toBe(keyLines("ab"));
  await install("0.5.1");
  expect(trust()).toBe(keyLines("ac"));
  await install("0.4.0", { older: true, dir: at("program", "releases", "0.4.0") });
  expect(readInstalled(at("program"))?.version).toBe("0.4.0");
  expect(trust()).toBe(keyLines("ac"));
  expect(readFileSync(at("install", "release.txt"), "utf8")).toContain("version 0.5.1\n");
  expect(out).toContain("Laptops keep getting release 0.5.1 of the client.");
  expect(installedReleases()).toEqual(["0.4.0", "0.5.1"]);
  // Newer than the installed release, but not than the one whose keys are in use.
  await install("0.5.0");
  expect(trust()).toBe(keyLines("ac"));
  // The same old release from outside the program folder is checked against the keys in use.
  rmSync(at("program", "releases", "0.4.0"), { recursive: true, force: true });
  await refused("0.4.0", "not signed by a key", { older: true });
});

test("a wrong account prevents the start", async () => {
  await install("0.5.0");
  w.on = (change) => {
    if (change === "watchdog task") w.service!.account = "LocalSystem";
  };
  const changes = await refused("0.5.1", "is set to the account LocalSystem and not to NT SERVICE");
  expect(changes.at(-1)).toBe("watchdog task");
  expect(w.service).toMatchObject({ state: "Stopped", start: "Disabled" });
  expect(out).toContain("Do not start the service irl-agent by hand");
  expect(out).not.toContain("start= auto");
});

test("a service that another program enabled or started in between ends the run", async () => {
  await install("0.5.0");
  w.on = (change) => {
    if (change === "watchdog task") w.service!.start = "Auto";
  };
  expect((await refused("0.5.1", "was started or enabled by another program")).at(-1)).toBe("watchdog task");
});

test("nothing is published and no release is removed when the service does not come up", async () => {
  await install("0.5.0");
  await install("0.5.1");
  w.healthy = false;
  await refused("0.6.0", "did not answer within 60 seconds");
  expect(out).toContain("To go back to release 0.5.1, follow docs/runbooks/upgrades.md.");
  expect(readFileSync(at("install", "release.txt"), "utf8")).toContain("version 0.5.1\n");
  expect(installedReleases()).toEqual(["0.5.0", "0.5.1", "0.6.0"]);
  w.healthy = true;
  await install("0.6.0");
  expect(installedReleases()).toEqual(["0.5.1", "0.6.0"]);
});

/** 0.4.0 and 0.5.0 came up, and 0.5.1 is in place but was not up within the 60 seconds. */
async function lateRelease(): Promise<void> {
  await install("0.4.0");
  await install("0.5.0");
  w.healthy = false;
  await refused("0.5.1", "did not answer within 60 seconds");
  expect(record()).toMatchObject({ release: "0.5.0", previous: "0.4.0" });
}
const copyOf = (from: string, to: string) => at("admin", "pre-upgrade", copies().filter((name) => name.startsWith(`irl-${from}-to-${to}-`)).sort().at(-1)!);

test("a release that came up late is the release before the next one, which keeps its folder", async () => {
  await lateRelease();
  w.healthy = true;
  await install("0.6.0");
  expect(record()).toMatchObject({ release: "0.6.0", previous: "0.5.1" });
  expect(installedReleases()).toEqual(["0.5.1", "0.6.0"]);
});

test("a release that came up late is named as the way back, with its own copy, also by a second run", async () => {
  await lateRelease();
  w.healthy = true;
  // Cut short once the service is stopped, when nobody can see any more that it worked.
  w.on = (change) => (change.includes("obj=") ? 5 : undefined);
  deps.portAnswers = async () => w.changes.includes("stop");
  await refused("0.6.0", "Another program answers");
  deps.portAnswers = async () => false;
  w.on = (change) => (change === "event source" ? 5 : undefined);
  for (let i = 0; i < 2; i++) {
    await install("0.6.0", { code: 1 });
    expect(out).toContain(`To go back to release 0.5.1, follow docs/runbooks/upgrades.md. The database from before is in ${copyOf("0.5.1", "0.6.0")}.`);
    expect(out).not.toContain("0.5.0");
  }
  expect(installedReleases()).toEqual(["0.4.0", "0.5.0", "0.5.1", "0.6.0"]);
});

test("a release that never came up is not the way back, but its folder and its copy are kept and named", async () => {
  await lateRelease();
  for (const state of ["Running", "Stopped"]) {
    w.service!.state = state;
    await refused("0.6.0", "did not answer within 60 seconds");
    expect(out).toContain(`To go back to release 0.5.0, follow docs/runbooks/upgrades.md. The database from before is in ${copyOf("0.5.0", "0.5.1")}. The database as release 0.5.1 left it is in ${copyOf("0.5.1", "0.6.0")}.`);
    // As before that run.
    await refused("0.5.1", "did not answer within 60 seconds", { older: true });
  }
  w.on = (change) => void (change === "start" && (w.healthy = true));
  await install("0.6.0");
  expect(record()).toMatchObject({ release: "0.6.0", previous: "0.5.0" });
  expect(installedReleases()).toEqual(["0.5.0", "0.5.1", "0.6.0"]);
});

test("an answer from before this start does not count, and a first install says how to go back", async () => {
  deps.readHealth = async () => ({ status: "ok", now: "2026-12-20T15:00:00Z", started_at: "2026-12-20T15:00:00Z", model: "available", engine: null, maintenance: false });
  await refused("0.5.0", "did not answer within 60 seconds");
  expect(out).toContain('"Going back to the foreground service" in docs/runbooks/workstation-install.md');
  expect(out).toContain(`The database from before is in ${at("admin", "pre-upgrade", copies()[0]!)}.`);
});

test("a program that still answers on the service's port, or a service that does not stop, ends the run", async () => {
  const { portAnswers } = deps;
  deps.portAnswers = async () => true;
  expect(await refused("0.5.0", "Another program answers on port 8787")).toEqual([]);
  expect(existsSync(at("admin"))).toBe(false);
  deps.portAnswers = portAnswers;
  await install("0.5.0");
  w.pending = 1000;
  expect(await refused("0.5.1", "did not stop within 30 seconds")).toEqual(["config start= disabled", "stop", "config start= auto"]);
});

test("a stop that fails leaves the start type as it was, or says how to set it", async () => {
  await install("0.5.0");
  const stop = (auto: number) => (w.on = (change) => (change === "stop" ? 5 : change === "config start= auto" ? auto : undefined));
  stop(0);
  await refused("0.5.1", "did not stop within 30 seconds");
  expect(w.service).toMatchObject({ state: "Running", start: "Auto" });
  expect(out).not.toContain("is disabled");
  stop(5);
  await refused("0.5.1", "did not stop within 30 seconds. The service irl-agent may still run, but it is disabled, so Windows would not start it again after a crash or a restart. Run sc.exe config irl-agent start= auto, also while it runs.");
  expect(w.service).toMatchObject({ state: "Running", start: "Disabled" });
  // It is still disabled from the run before.
  stop(0);
  await refused("0.5.1", "did not stop within 30 seconds");
  expect(w.service).toMatchObject({ state: "Running", start: "Auto" });
  // Going back starts with a service that the runbook has disabled and stopped. Windows does not say so any more.
  w.on = () => {};
  Object.assign(w.service!, { state: "Stopped", start: "Disabled" });
  deps.run = async (cmd, args, o) => (w.changes.length > 0 && args.at(-1)!.includes("Win32_Service") ? { status: 1, stdout: "", stderr: "no answer" } : w.run(cmd, args, o));
  expect(await refused("0.5.0", "no answer", { older: true })).toEqual(["config start= disabled"]);
});

test("an irl-agent.xml that cannot be read is refused with its remedy, which keeps the release before", async () => {
  await install("0.5.0");
  await install("0.5.1");
  const file = at("program", "winsw", "irl-agent.xml");
  const before = record();
  for (const bad of ["", "\0".repeat(900)]) {
    writeFileSync(file, bad);
    expect(await refused("0.6.0", `${file} cannot be read. Do not delete it, because install-release would then forget the release before. Follow "When irl-agent.xml is missing or cannot be read" in docs/runbooks/workstation-install.md.`)).toEqual([]);
    // The line of that runbook. PowerShell 5.1 writes a byte order mark.
    const line = /-Value '(<service>.*<\/service>)'/.exec(readFileSync(join(import.meta.dir, "../../../docs/runbooks/workstation-install.md"), "utf8"))![1]!;
    writeFileSync(file, `\ufeff${line.replace("C:\\Program Files\\IRL Agent", at("program")).replace("<version>", "0.5.1").replace("<config-dir>\\service.config.json", configPath())}\r\n`);
    expect(readInstalled(at("program"))).toEqual({ version: "0.5.1", configPath: configPath() });
    await install("0.5.1");
    expect(record()).toEqual(before);
    expect(installedReleases()).toEqual(["0.5.0", "0.5.1"]);
    expect(readFileSync(file, "utf8")).toContain("<id>irl-agent</id>");
  }
});

const OLDER = MIGRATIONS.length - 1;
/** Puts the database of an older release in place, in use and with a log beside it, as one that crashed leaves it. */
function olderDb(sql = ""): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(at("data", `irl.db${suffix}`), { force: true });
  const file = join(mkdtempSync(at("older ")), "irl.db");
  const db = new Database(file);
  db.run("PRAGMA synchronous = OFF");
  db.run("PRAGMA journal_mode = WAL");
  for (const m of MIGRATIONS.slice(0, OLDER)) db.run(m);
  db.run(`PRAGMA user_version = ${OLDER}`);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 1)");
  db.run("INSERT INTO alerts (kind, raised_at, acknowledged_by_user_id, details) VALUES ('disk_full', 1, 1, '{\"used_pct\":80}')");
  if (sql) db.run(sql);
  for (const suffix of ["", "-wal"]) cpSync(`${file}${suffix}`, at("data", `irl.db${suffix}`));
  db.close();
}

test("a database that cannot be migrated is found on a copy, before the release is switched", async () => {
  await install("0.5.0");
  // A row that refers to nobody, as a repair by hand can leave it.
  olderDb("PRAGMA foreign_keys = OFF; INSERT INTO viewer_sessions VALUES ('s', 99, 1)");
  const files = () => ["irl.db", "irl.db-wal"].map((name) => readFileSync(at("data", name)).toString("base64"));
  const before = [files(), record(), copies(), trust()];
  expect(await refused("0.5.1", "The database cannot be upgraded for this release. This was tried on a copy, and the database itself was not changed. database migration")).toEqual(["config start= disabled", "stop"]);
  expect(out).toContain("in viewer_sessions (to viewers) Correct the cause and run the same command again. If the service is stopped, sc.exe config irl-agent start= auto and then Start-Service irl-agent start the installed release again.");
  expect(readInstalled(at("program"))?.version).toBe("0.5.0");
  // The copy holds personal data and has no use.
  expect([files(), record(), copies(), trust()]).toEqual(before);
  // The same data without the fault.
  olderDb();
  await install("0.5.1");
  expect(copies()).toHaveLength(2);
});

test("a setup program of another release does not install one with another schema", async () => {
  await install("0.5.0");
  const dir = mkdtempSync(at("later "));
  cpSync(releases["0.5.1"]!, dir, { recursive: true });
  writeFileSync(join(dir, "release.txt"), readFileSync(join(dir, "release.txt"), "utf8").replace(/^schema .*$/m, `schema ${MIGRATIONS.length + 1}`));
  expect(await refused("0.5.1", `Run the command with the setup program of that release, ${join(dir, "service", "irl-setup.exe")}.`, { dir })).toEqual([]);
  expect(w.service!.state).toBe("Running");
});

test("the files that a later run reads are on the disk before they get their names", async () => {
  const real = fs.fsyncSync;
  const flushed: string[] = [];
  const spy = spyOn(fs, "fsyncSync").mockImplementation((fd) => {
    // What has a temporary name now has just been written.
    for (const dir of [at("config"), at("admin", "pre-upgrade"), at("program", "winsw"), at("install")]) if (existsSync(dir)) flushed.push(...readdirSync(dir).filter((name) => /\.(new|partial)$/.test(name)).sort());
    real(fd);
  });
  try {
    await install("0.5.0");
  } finally {
    spy.mockRestore();
  }
  expect([...new Set(flushed)]).toEqual(["folders.json.new", `${copies()[0]}.partial`, "irl-agent.exe.new", "irl-agent.xml.new", "allowed_signers.new", "install.ps1.new", "install.sh.new", "release.txt.new"]);
});

test("a signature check that never ends is stopped, says to use the desktop, and leaves the service running", async () => {
  await install("0.5.0");
  const original = AbortSignal.timeout;
  let child = 0;
  deps.run = (cmd, args, o) => {
    if (!cmd.endsWith("ssh-keygen.exe")) return w.run(cmd, args, o);
    child++;
    // A real program that reads its input and does not end, as in an SSH session on Windows.
    return spawnRun(process.execPath, ["-e", "setInterval(() => {}, 1000)"], o);
  };
  const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => original.call(AbortSignal, ms === 30_000 ? 200 : ms));
  try {
    expect(await refused("0.5.1", "ssh-keygen did not finish the signature check. In an SSH session it never does. Run this command on the workstation's desktop")).toEqual([]);
  } finally {
    spy.mockRestore();
  }
  expect([child, w.service!.state, installedReleases()]).toEqual([1, "Running", ["0.5.0"]]);
});

test("a command of Windows that hangs ends the run, and the steps that can take long have no limit", async () => {
  const original = AbortSignal.timeout;
  const unlimited = new Set<string>();
  let hangs = "";
  deps.run = (cmd, args, o) => {
    if (!o?.signal) unlimited.add([cmd.split(/[\\/]/).at(-1), args[0] === "-NoProfile" ? /\w+(?=\(\$env:IRL_FOLDER)/.exec(args.at(-1)!)?.[0] : args[0]].join(" "));
    return hangs && args.join(" ").includes(hangs) ? new Promise(() => {}) : w.run(cmd, args, o);
  };
  await install("0.5.0");
  expect([...unlimited].sort()).toEqual(["irl-agent.exe install", "powershell.exe CreateDirectory", "powershell.exe SetAccessControl", "sc.exe start"]);
  const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => original.call(AbortSignal, ms === 120_000 ? 200 : ms));
  try {
    for (const [what, message] of [
      ["Win32_Service", "A PowerShell command failed. It did not end within 120 seconds."],
      ["config irl-agent start= disabled", "could not be set to disabled"],
      ["/L APPLICATION", "did not accept an entry"],
    ] as const) {
      hangs = what;
      await refused("0.5.1", message);
    }
  } finally {
    spy.mockRestore();
  }
});

test("a release that migrates the database gets a copy even when an earlier run installed it", async () => {
  await install("0.5.0");
  olderDb();
  w.healthy = false;
  await install("0.5.0", { code: 1 });
  expect(copies()).toHaveLength(2);
  const copy = openReadOnly(at("admin", "pre-upgrade", copies().sort().at(-1)!));
  expect(copy.get<{ user_version: number }>("PRAGMA user_version")).toEqual({ user_version: OLDER });
  copy.close();
  // Reading did not migrate the original.
  const original = openReadOnly(at("data", "irl.db"));
  expect(original.get<{ user_version: number }>("PRAGMA user_version")).toEqual({ user_version: OLDER });
  original.close();
});

test("portAnswers sees a listener", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address() as { port: number };
  expect(await windowsInstallDeps.portAnswers("127.0.0.1", port)).toBe(true);
  await new Promise((done) => server.close(done));
  expect(await windowsInstallDeps.portAnswers("127.0.0.1", port)).toBe(false);
});
