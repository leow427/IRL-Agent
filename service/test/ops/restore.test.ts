import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as files from "../../../shared/src/files";
import { runSetup } from "../../src/cli/setup";
import { MIGRATIONS } from "../../src/db/migrations";
import { type Db, openDb } from "../../src/db/sqlite";
import { appendAudit, checkAuditChain, listAudit, verifyAuditChain } from "../../src/records/audit";
import { keyId } from "../../src/ops/backup";
import type { InstallDeps } from "../../src/ops/install-release";
import { restoreDatabase, verifyBackup } from "../../src/ops/restore";
import { winswXml } from "../../src/ops/windows-service";
import { ADMINISTRATORS, CLOSED, fakeWindows, SERVICE_SID } from "../support/fake-windows";
import { TEST_DB } from "../support/test-db";

const KEY = "ab".repeat(32);
const OTHER_KEY = "cd".repeat(32);
const idOf = (key: string) => keyId(Buffer.from(key, "hex"));
const at0 = Date.UTC(2026, 11, 18, 9, 15);

let templates: string;
/** A decrypted backup of schema `version`, made with KEY unless `id` says otherwise. */
function makeCopy(file: string, version = MIGRATIONS.length, id = parseInt(idOf(KEY), 16) | 0): void {
  // In memory: a file would be flushed at each of these statements, which takes seconds on a Windows runner.
  const raw = new Database(":memory:");
  for (const sql of MIGRATIONS.slice(0, version)) raw.run(sql);
  raw.run(`PRAGMA user_version = ${version}`);
  raw.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 1)");
  raw.run("INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at) VALUES (1, 'h', 'laptop', 'windows', 1, 1, 0, 1)");
  if (version >= 8) {
    raw.run("INSERT INTO viewers (id, name, created_at) VALUES (3, 'Person C', 1)");
    raw.run("INSERT INTO viewer_links VALUES (3, 'HASH-OF-A-LINK', 99999999999999)");
    raw.run("INSERT INTO viewer_sessions VALUES ('HASH-OF-A-SESSION', 3, 1)");
  }
  if (version >= 14) {
    raw.run("INSERT INTO browser_codes VALUES (1, 'HASH-OF-A-BROWSER-CODE', 99999999999999)");
    raw.run("INSERT INTO browser_sessions (token_hash, user_id, device_id, last_used_at) VALUES ('HASH-OF-A-BROWSER', 1, 1, 99999999999999)");
  }
  const db = { get: (q: string) => raw.query(q).get() ?? undefined, run: (q: string, ...p: string[]) => raw.query(q).run(...p), transaction: (fn: () => unknown) => fn() } as unknown as Db;
  for (const action of ["setup.admin_created", "setup.code_issued"] as const) appendAudit(db, { now: () => at0 }, { actor: { kind: "setup" }, action });
  raw.run(`PRAGMA application_id = ${id}`);
  raw.run("VACUUM INTO ?", [file]);
  raw.close();
}
beforeAll(() => {
  templates = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-copies-")));
  makeCopy(join(templates, "current"));
  makeCopy(join(templates, "schema 7"), 7);
  makeCopy(join(templates, "no id"), undefined, 0);
});
afterAll(() => rmSync(templates, { recursive: true, force: true }));

let root: string;
let w: ReturnType<typeof fakeWindows>;
let deps: InstallDeps;
let out: string;
/** The configuration's folder, and the folders beside it. */
let lab: string;
const write = (text: string) => void (out += text);
const at = (...parts: string[]) => join(lab, ...parts);
const given = (...parts: string[]) => at("admin", "restore", ...parts);
const text = (file: string) => readFileSync(file, "utf8");

/** Closed folders as the runbooks and install-release leave them, with a database and a key. */
function makeLab(dir: string, port: number): void {
  mkdirSync(dir);
  for (const name of ["config", "data", "secrets", "admin", "admin/restore"]) {
    mkdirSync(join(dir, name));
    w.access.set(join(dir, name), { owner: ADMINISTRATORS, sddl: CLOSED });
  }
  const config = {
    listen: { port, health_port: port + 1 },
    data_dir: join(dir, "data"),
    secrets_dir: join(dir, "secrets"),
    admin_dir: join(dir, "admin"),
    lab_time_zone: "America/Chicago",
    engine: { api_key_file: join(dir, "secrets", "engine-api-key"), upstream_model: "m" },
    model: { context_tokens: 1000, max_output_tokens: 100 },
  };
  writeFileSync(join(dir, "config", "service.config.json"), JSON.stringify(config));
  writeFileSync(join(dir, "data", "irl.db"), "the old database");
  writeFileSync(join(dir, "secrets", "student-id-key"), KEY);
}
const change = (o: Record<string, unknown>, file = at("config", "service.config.json")) => writeFileSync(file, JSON.stringify({ ...JSON.parse(text(file)), ...o }));

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "irl restore ")));
  w = fakeWindows();
  out = "";
  lab = join(root, "lab");
  makeLab(lab, 18_787);
  copyFileSync(join(templates, "current"), given("irl.db"));
  mkdirSync(join(root, "program", "winsw"), { recursive: true });
  const configPath = at("config", "service.config.json");
  writeFileSync(join(root, "program", "winsw", "irl-agent.xml"), winswXml({ releaseDir: join(root, "program", "releases", "0.5.0"), configPath, logsDir: at("logs") }));
  w.service = { state: "Stopped", start: "Auto", account: "NT SERVICE\\irl-agent" };
  deps = { run: w.run, now: () => (w.clock += 1000), sleep: async () => {}, readHealth: async () => null, portAnswers: async () => false, installRoot: join(root, "program") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function restore(o: { from?: string; keys?: string; config?: string; code?: 0 | 1; allowBrokenChain?: boolean } = {}): Promise<void> {
  out = "";
  const code = await restoreDatabase({ configPath: o.config ?? at("config", "service.config.json"), from: o.from ?? given("irl.db"), keys: o.keys, allowBrokenChain: o.allowBrokenChain }, deps, write);
  expect(code, out).toBe(o.code ?? 0);
}
const contents = () => Object.fromEntries(["data", "secrets", "admin"].map((name) => [name, readdirSync(at(name)).sort()]));
const replaced = () => readdirSync(at("admin")).filter((name) => name.startsWith("replaced-")).sort();
const STAYS = "The service irl-agent stays disabled until a restore succeeds. Run the restore again.\n";
const START_OLD = "Nothing was moved. To start the service irl-agent again with the old database, run sc.exe config irl-agent start= auto, then Start-Service irl-agent.\n";
/** The restore must fail with this text, leave every file as it was and, unless `late`, never touch the service. */
async function refused(message: string, { late = false, ...o }: Parameters<typeof restore>[0] & { late?: boolean } = {}): Promise<void> {
  w.changes = [];
  const before = [contents(), text(at("data", "irl.db")), text(at("secrets", "student-id-key"))];
  await restore({ ...o, code: 1 });
  expect(out).toContain(message);
  expect([contents(), text(at("data", "irl.db")), text(at("secrets", "student-id-key"))]).toEqual(before);
  if (!late) expect(w.changes).toEqual([]);
}
function withDb<T>(fn: (db: Db) => T, file = at("data", "irl.db")): T {
  const db = openDb(file, TEST_DB);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

test("a restore replaces a damaged database, keeps it aside with its log, and leaves the service disabled", async () => {
  writeFileSync(at("data", "irl.db-wal"), "the old log");
  await restore();
  const [name] = replaced();
  const folder = at("admin", name!);
  expect(out).toBe(
    `Database restored. The replaced files are in ${folder}. Every manager needs a new dashboard link.\n` +
      "The service irl-agent is disabled. To start it, run sc.exe config irl-agent start= auto, then Start-Service irl-agent. For a rollback, run install-release first, as upgrades.md says.\n" +
      "The watchdog deletes the replaced files after 30 days.\n",
  );
  expect(w.service).toMatchObject({ state: "Stopped", start: "Disabled" });
  expect(w.changes).toEqual(["config start= disabled"]);
  expect([text(join(folder, "irl.db")), text(join(folder, "irl.db-wal"))]).toEqual(["the old database", "the old log"]);
  // The decrypted copy is gone, and nothing is left beside the new database.
  expect(contents()).toEqual({ data: ["irl.db"], secrets: ["student-id-key"], admin: ["replaced-" + name!.slice(9), "restore"] });
  expect(readdirSync(given())).toEqual([]);
  expect(text(at("data", "irl.db"))).not.toMatch(/HASH-OF-A/);
  withDb((db) => {
    expect(db.all("SELECT id, name FROM viewers")).toEqual([{ id: 3, name: "Person C" }]);
    expect(db.all("SELECT viewer_id FROM viewer_links UNION ALL SELECT viewer_id FROM viewer_sessions UNION ALL SELECT device_id FROM browser_codes UNION ALL SELECT device_id FROM browser_sessions")).toEqual([]);
    expect(listAudit(db, { limit: 10 }).map((e) => [e.actor_kind, e.action])).toEqual([["setup", "setup.admin_created"], ["setup", "setup.code_issued"], ["setup", "database.restored"]]);
    expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 3 });
  });
});

test("a copy from before the dashboard keeps its schema, and the service migrates it at its next start", async () => {
  copyFileSync(join(templates, "schema 7"), given("irl.db"));
  await restore();
  const raw = new Database(at("data", "irl.db"), { readonly: true });
  expect(raw.query("PRAGMA user_version").get()).toEqual({ user_version: 7 });
  raw.close();
  expect(withDb((db) => [db.get("PRAGMA user_version"), verifyAuditChain(db)])).toEqual([{ user_version: MIGRATIONS.length }, { ok: true, checked: 3 }]);
});

test("a service that is not stopped, or starts in the meantime, is refused and keeps starting by itself", async () => {
  w.service!.state = "Running";
  await refused("The service irl-agent is not stopped. Run sc.exe config irl-agent start= disabled; Stop-Service irl-agent, then run the restore again.");
  expect(w.changes).toEqual([]);
  w.service!.state = "Stopped";
  w.on = (name) => void (name === "config start= disabled" && (w.service!.state = "Start Pending"));
  await refused("was started in the meantime", { late: true });
  expect(out).not.toContain("Nothing was moved");
  expect(w.changes).toEqual(["config start= disabled", "config start= auto"]);
  expect(w.service!.start).toBe("Auto");
});

test("a service that another program enables before the files are moved stops the restore", async () => {
  deps.now = () => {
    if (w.service!.start === "Disabled") w.service!.start = "Auto";
    return (w.clock += 1000);
  };
  await refused(`was started or enabled by another program. ${START_OLD}`, { late: true });
});

test("a service that was disabled just before Windows stops answering is not left without a word", async () => {
  deps.run = async (cmd, args, o) => {
    if (w.changes.length > 0 && args.at(-1)!.includes("Win32_Service")) return { status: 1, stdout: "", stderr: "no answer" };
    return w.run(cmd, args, o);
  };
  await refused(`A PowerShell command failed. no answer ${START_OLD}`, { late: true });
  expect(w.service!.start).toBe("Disabled");
});

test("after a restore that stopped halfway, a refusal does not say to start the service", async () => {
  for (const lost of [at("data", "irl.db"), at("secrets", "student-id-key")]) {
    const before = readFileSync(lost);
    rmSync(lost);
    await restore({ from: at("config", "service.config.json"), keys: given("irl.db"), code: 1 });
    expect(out).toContain("is not a database");
    expect(out).toEndWith(" Do not start the service irl-agent before a restore has succeeded, because its database or its key is missing.\n");
    writeFileSync(lost, before);
  }
});

test("the installed service is recognised by its data folder, not by the path of the configuration", async () => {
  mkdirSync(at("other"));
  w.access.set(at("other"), { owner: ADMINISTRATORS, sddl: CLOSED });
  const other = at("other", "copy.json");
  copyFileSync(at("config", "service.config.json"), other);
  if (process.platform === "win32") change({ data_dir: at("data").toUpperCase() }, other);
  w.service!.state = "Running";
  await refused("is not stopped", { config: other });
  // Half of the real configuration would put the key in another place.
  change({ secrets_dir: at("elsewhere") }, other);
  await refused("secrets_dir or admin_dir is another folder than in", { config: other });
});

test("an installed service whose configuration cannot be read is refused", async () => {
  rmSync(join(root, "program", "winsw", "irl-agent.xml"));
  const remedy = 'Follow "When irl-agent.xml is missing or cannot be read" in docs/runbooks/workstation-install.md.';
  await refused(`its configuration cannot be read, so this command cannot tell whether the database is in use. The file of WinSW that names it is missing. ${remedy}`);
  expect(w.changes).toEqual([]);
  writeFileSync(join(root, "program", "winsw", "irl-agent.xml"), "");
  await refused(remedy);
});

test("a drill beside the running service leaves it alone, and must not share a folder with it", async () => {
  w.service!.state = "Running";
  const real = lab;
  const before = contents();
  lab = join(root, "drill");
  makeLab(lab, 28_787);
  rmSync(at("data", "irl.db"));
  rmSync(at("secrets", "student-id-key"));
  copyFileSync(join(templates, "current"), given("irl.db"));
  writeFileSync(given("key"), `${KEY}\r\n`);
  await restore({ keys: given("key") });
  expect(out).not.toContain("The service irl-agent");
  expect([text(at("secrets", "student-id-key")), readdirSync(given()), readdirSync(at("admin", replaced()[0]!))]).toEqual([KEY, [], []]);
  change({ secrets_dir: join(real, "secrets") });
  await restore({ code: 1 });
  expect(out).toContain("A drill needs folders of its own.");
  lab = real;
  expect(contents()).toEqual(before);
  expect([w.changes, w.service!.start]).toEqual([[], "Auto"]);
});

test("a service that answers on either port is refused", async () => {
  for (const busy of [18_787, 18_788]) {
    deps.portAnswers = async (_, port) => port === busy;
    await refused(`Another program answers on port ${busy}. If it is the service in a window, stop it there with Ctrl+C. ${START_OLD}`);
  }
});

test("a folder behind a link, or one that another account owns or may enter, is refused", async () => {
  for (const name of ["data", "secrets", "admin"]) {
    const target = join(root, `real ${name}`);
    mkdirSync(target);
    if (name === "admin") mkdirSync(join(target, "restore"));
    symlinkSync(target, at(`${name}-link`), "junction");
    const before = text(at("config", "service.config.json"));
    change({ [`${name}_dir`]: at(`${name}-link`) });
    w.service = null;
    await refused("may be a link");
    expect(readdirSync(target)).toEqual(name === "admin" ? ["restore"] : []);
    writeFileSync(at("config", "service.config.json"), before);
  }
  w.service = { state: "Stopped", start: "Auto", account: "NT SERVICE\\irl-agent" };
  w.access.set(at("admin"), { owner: "S-1-5-21-9", sddl: CLOSED });
  await refused("belongs to another account");
  w.access.set(at("admin"), { owner: ADMINISTRATORS, sddl: `${CLOSED}(A;OICI;0x1200a9;;;BU)` });
  await refused('Follow items 1 and 2 of "Repairing a folder that is already set up" in docs/runbooks/workstation-install.md, then run the restore again, not install-release.');
  w.service = null;
  await refused("For a drill, make new folders with the command in docs/runbooks/backup-and-restore.md.");
  w.service = { state: "Stopped", start: "Auto", account: "NT SERVICE\\irl-agent" };
  w.access.set(at("admin"), { owner: ADMINISTRATORS, sddl: CLOSED });
  w.access.set(at("data"), { owner: ADMINISTRATORS, sddl: `${CLOSED}(A;OICI;0x1301bf;;;${SERVICE_SID})` });
  await restore();
});

test("a key that does not belong to the backup, is missing or is no key is refused", async () => {
  writeFileSync(given("key"), OTHER_KEY);
  const wrong = `does not belong to this backup. Decrypt irl-keys-${idOf(KEY)}.age and give it with --keys.`;
  await refused(wrong, { keys: given("key") });
  writeFileSync(at("secrets", "student-id-key"), OTHER_KEY);
  await refused(wrong);
  writeFileSync(given("key"), "not a key");
  await refused("is not a readable student ID key", { keys: given("key") });
  expect(out).not.toContain("not a key");
  // With the right one, the old key goes aside.
  writeFileSync(given("key"), KEY);
  await restore({ keys: given("key") });
  expect([text(at("secrets", "student-id-key")), text(at("admin", replaced()[0]!, "student-id-key"))]).toEqual([KEY, OTHER_KEY]);
  // A copy from before the first backup names no key.
  copyFileSync(join(templates, "no id"), given("irl.db"));
  writeFileSync(at("secrets", "student-id-key"), OTHER_KEY);
  await restore();
});

test("a folder or a second name in place of a file of the database is refused before anything moves", async () => {
  const other = join(root, "other");
  writeFileSync(other, "keep");
  linkSync(other, at("data", "irl.db-journal"));
  await refused("irl.db-journal must be an ordinary file with one name", { late: true });
  rmSync(at("data", "irl.db-journal"));
  mkdirSync(at("data", "irl.db-shm"));
  await refused("irl.db-shm must be an ordinary file with one name", { late: true });
  expect(text(other)).toBe("keep");
});

test("what an earlier restore left is deleted, not followed, written into or replayed", async () => {
  const other = join(root, "other");
  writeFileSync(other, "keep");
  linkSync(other, at("data", "irl.db.restoring"));
  linkSync(other, at("data", "irl.db.restoring-anchor"));
  linkSync(other, at("secrets", "student-id-key.restoring"));
  for (const suffix of ["-journal", "-wal", "-shm"]) writeFileSync(at("data", `irl.db.restoring${suffix}`), "old");
  await restore();
  expect(text(other)).toBe("keep");
  expect(contents()).toMatchObject({ data: ["irl.db"], secrets: ["student-id-key"] });
  expect(withDb((db) => verifyAuditChain(db))).toEqual({ ok: true, checked: 3 });
});

test("a restore that stopped at any move is finished by a second one, and no file is lost", async () => {
  writeFileSync(given("key"), KEY);
  const original = files.rename;
  for (let stopAt = 1; stopAt <= 4; stopAt++) {
    for (const name of replaced()) rmSync(at("admin", name), { recursive: true });
    copyFileSync(join(templates, "current"), given("irl.db"));
    writeFileSync(given("key"), KEY);
    writeFileSync(at("data", "irl.db"), "the old database");
    writeFileSync(at("secrets", "student-id-key"), KEY);
    let moves = 0;
    const spy = spyOn(files, "rename").mockImplementation((from, to) => {
      if (++moves === stopAt) throw new Error("the power went");
      original(from, to);
    });
    try {
      await restore({ keys: given("key"), code: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(out).toContain(STAYS);
    // What is in place is the old database, none, or the whole new one.
    if (existsSync(at("data", "irl.db")) && text(at("data", "irl.db")) !== "the old database") expect(text(at("data", "irl.db"))).not.toMatch(/HASH-OF-A/);
    expect(readdirSync(given()).sort()).toEqual(["irl.db", "key"]);
    await restore({ keys: given("key") });
    expect(replaced().filter((name) => existsSync(at("admin", name, "irl.db")) && text(at("admin", name, "irl.db")) === "the old database")).toHaveLength(1);
    expect(contents()).toMatchObject({ data: ["irl.db"], secrets: ["student-id-key"] });
  }
});

test("the old files are copied when admin_dir lies on another drive", async () => {
  const original = files.rename;
  const spy = spyOn(files, "rename").mockImplementation((from, to) => {
    if (to.includes("replaced-")) throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
    original(from, to);
  });
  try {
    await restore();
  } finally {
    spy.mockRestore();
  }
  expect(text(at("admin", replaced()[0]!, "irl.db"))).toBe("the old database");
});

test.skipIf(process.platform === "win32")("a copy on another drive is deleted when the old file stays, so that it is in one place", async () => {
  const spy = spyOn(files, "rename").mockImplementation(() => {
    // The copy succeeds, and the old file cannot be deleted.
    chmodSync(at("data"), 0o555);
    throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
  });
  try {
    await restore({ code: 1 });
  } finally {
    spy.mockRestore();
    chmodSync(at("data"), 0o755);
  }
  expect(out).toContain(STAYS);
  expect([text(at("data", "irl.db")), readdirSync(at("admin", replaced()[0]!))]).toEqual(["the old database", []]);
});

test("only the given files in admin_dir\\restore are deleted, and a database that was in use is accepted", async () => {
  const elsewhere = join(root, "pre-upgrade.db");
  copyFileSync(given("irl.db"), elsewhere);
  // Leaves it in WAL mode, as the files in replaced-<stamp> are.
  withDb(() => {}, elsewhere);
  await restore({ from: elsewhere });
  expect([existsSync(elsewhere), readdirSync(given())]).toEqual([true, ["irl.db"]]);
});

const USAGE = /^usage:/;
const setup = (argv: string[], install?: InstallDeps, elevated = true) => {
  out = "";
  return runSetup(argv, { readLine: async () => "", write, isElevated: () => elevated, clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} }, install });
};

test("verify-backup needs no elevation and no configuration, and changes nothing", async () => {
  const before = readFileSync(given("irl.db"));
  expect(await setup(["verify-backup", "--from", given("irl.db")], undefined, false)).toBe(0);
  expect(out).toBe(`Backup check: schema ${MIGRATIONS.length} (this release ${MIGRATIONS.length}), integrity ok, audit chain ok (2 entries), 1 accounts, 1 devices, newest audit entry 2026-12-18 09:15 UTC.\n`);
  expect(readFileSync(given("irl.db")).equals(before)).toBe(true);
  expect(readdirSync(given())).toEqual(["irl.db"]);
  expect(await setup(["verify-backup"], undefined, false)).toBe(1);
  expect(out).toMatch(USAGE);
});

test("restore needs elevation, Windows and a file", async () => {
  const argv = ["restore", "--config", at("config", "service.config.json"), "--from", given("irl.db")];
  expect([await setup(argv, deps, false), out]).toEqual([2, "This command requires local administrator rights.\n"]);
  expect([await setup(argv), out]).toEqual([1, "restore runs only on Windows.\n"]);
  expect(await setup(argv.slice(0, 3), deps)).toBe(1);
  expect(out).toMatch(USAGE);
  expect(await setup(argv, deps)).toBe(0);
});

test("a copy that is damaged, not whole, encrypted, too new or changed is refused, by the check and by the restore", async () => {
  const file = given("irl.db");
  const good = readFileSync(file);
  const edit = (sql: string) => {
    writeFileSync(file, good);
    const raw = new Database(file);
    raw.run(sql);
    raw.close();
  };
  const cases: Array<[string, () => void]> = [
    ["is not a database", () => writeFileSync(file, "age-encryption.org/v1\n")],
    ["is not a database", () => writeFileSync(file, "")],
    // SQLite itself calls this one intact.
    ["not complete", () => writeFileSync(file, good.subarray(0, -100))],
    ["malformed", () => writeFileSync(file, good.subarray(0, 8192))],
    ["database", () => writeFileSync(file, Buffer.from(good).fill(0x41, 4096, 12_288))],
    ["newer than this release", () => edit(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)],
    ["not one of this service", () => edit("PRAGMA user_version = 0")],
    ["is not the whole database", () => (writeFileSync(file, good), writeFileSync(`${file}-wal`, "x"))],
  ];
  for (const [reason, spoil] of cases) {
    spoil();
    out = "";
    expect(verifyBackup(file, write)).toBe(1);
    expect(out).toStartWith("Backup check failed: ");
    expect(out).toContain(reason);
    await refused(reason);
    // The flag is only for the audit chain.
    await refused(reason, { allowBrokenChain: true });
  }
});

test("a copy with a broken audit chain is told apart by the check, and restored only with the flag, which the audit log records", async () => {
  const file = given("irl.db");
  const good = readFileSync(file);
  const cases: Array<[number, string, string]> = [
    [2, "the first entry is missing", "DELETE FROM audit_log WHERE id = 1"],
    [1, "the first entry was changed", "UPDATE audit_log SET at = at + 1 WHERE id = 1"],
    [3, "one in the middle is missing", "DELETE FROM audit_log WHERE id = 2"],
    [2, "one in the middle was changed", "UPDATE audit_log SET action = 'user.created' WHERE id = 2"],
    [4, "the last one was changed", "UPDATE audit_log SET details = 'x' WHERE id = 4"],
  ];
  for (const [entry, name, sql] of cases) {
    writeFileSync(file, good);
    const raw = new Database(file);
    const db = { get: (q: string) => raw.query(q).get() ?? undefined, run: (q: string, ...p: string[]) => raw.query(q).run(...p), transaction: (fn: () => unknown) => fn() } as unknown as Db;
    for (let i = 0; i < 2; i++) appendAudit(db, { now: () => at0 }, { actor: { kind: "system" }, action: "device.removed" });
    raw.run("DROP TRIGGER audit_log_no_update");
    raw.run(sql);
    raw.close();

    out = "";
    expect(verifyBackup(file, write), name).toBe(3);
    expect(out).toStartWith(`Backup check: schema ${MIGRATIONS.length} (this release ${MIGRATIONS.length}), integrity ok, audit chain BROKEN at entry ${entry} (`);
    expect(out).toContain("The backup is complete and can be read, but its audit log was changed or damaged. A restore refuses it without --allow-broken-chain.");
    w.service = { state: "Stopped", start: "Auto", account: "NT SERVICE\\irl-agent" };
    await refused(`The audit chain of this copy is broken at entry ${entry}: its audit log was changed or damaged.`);
    expect(out).toContain(`add --allow-broken-chain. ${START_OLD}`);

    // As typed, so that the option is seen to arrive.
    const typed = ["restore", "--config", at("config", "service.config.json"), "--from", file];
    expect(await setup(typed, deps), name).toBe(1);
    out = "";
    expect(await setup([...typed, "--allow-broken-chain"], deps), name).toBe(0);
    expect(out, name).toStartWith(`Warning: the audit chain of this copy is broken at entry ${entry}. `);
    withDb((db) => {
      expect(listAudit(db, { limit: 10 }).at(-1), name).toMatchObject({ actor_kind: "setup", action: "database.restored", details: { allowed_broken_chain_at: entry } });
      appendAudit(db, { now: () => at0 }, { actor: { kind: "system" }, action: "user.created" });
      // Nothing after the old break is broken.
      expect(checkAuditChain(db).brokenIds, name).toEqual([entry]);
    });
    writeFileSync(at("data", "irl.db"), "the old database");
  }
});

test("the flag changes nothing for a copy whose chain is whole", async () => {
  expect(await setup(["restore", "--config", at("config", "service.config.json"), "--from", given("irl.db"), "--allow-broken-chain"], deps)).toBe(0);
  expect(out).toStartWith("Database restored.");
  withDb((db) => expect(listAudit(db, { limit: 10 }).at(-1)).toMatchObject({ action: "database.restored", details: {} }));
});
