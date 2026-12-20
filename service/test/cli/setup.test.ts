import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { EnrollResponse } from "@irl/shared";
import { hasHighIntegrity, isElevated, type RunCommand } from "../../src/cli/elevation";
import { openContext, readLineFrom, refuseLinkedDataDir, runSetup } from "../../src/cli/setup";
import { loadConfig } from "../../src/config";
import { createApp } from "../../src/http/app";
import { listDevicesForUser, removeDevice } from "../../src/identity/devices";
import { listUsers } from "../../src/identity/users";
import { listAudit, verifyAuditChain } from "../../src/records/audit";
import { readEngineApiKey, readStudentIdKey, STUDENT_ID_KEY_FILE } from "../../src/secrets";
import { call, cleanupSetupFixtures, createSetupFixture } from "../support/harness";

afterEach(cleanupSetupFixtures);

const REFUSED = "This command requires local administrator rights.\n";
const CODE = /[0-9A-Z]{4}-[0-9A-Z]{4}/;

const paths = (configPath: string) => {
  const c = loadConfig(configPath);
  return { db: join(c.data_dir, "irl.db"), studentIdKey: join(c.secrets_dir, STUDENT_ID_KEY_FILE), engineKey: c.engine.api_key_file };
};

async function initialized() {
  const f = createSetupFixture();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  f.clearOutput();
  return f;
}

async function createAdmin(f: Awaited<ReturnType<typeof initialized>>) {
  f.answers.push("0000000");
  const code = await runSetup(["create-admin", "--config", f.configPath, "--name", "Person A"], f.io);
  return { code, out: f.output() };
}

function withApp<T>(f: Awaited<ReturnType<typeof initialized>>, fn: (ctx: ReturnType<typeof openContext>, app: ReturnType<typeof createApp>) => Promise<T>): Promise<T> {
  const ctx = openContext(loadConfig(f.configPath), f.clock);
  return fn(ctx, createApp(ctx)).finally(() => ctx.db.close());
}

const enrollBody = (code?: string) => ({ student_id: "0000000", device_name: "laptop", platform: "windows", ...(code ? { code } : {}) });

test("refuses to run without local administrator rights", async () => {
  const f = createSetupFixture();
  for (const argv of [["init", "--config", f.configPath], ["create-admin", "--config", f.configPath, "--name", "A"], ["issue-code", "--config", f.configPath, "--user", "1"], []]) {
    f.clearOutput();
    expect(await runSetup(argv, { ...f.io, isElevated: () => false })).toBe(2);
    expect(f.output()).toBe(REFUSED);
  }
  // Nothing was created.
  expect(existsSync(paths(f.configPath).db)).toBe(false);
  expect(existsSync(paths(f.configPath).studentIdKey)).toBe(false);
});

test("init creates the key files once and never prints their contents", async () => {
  const f = createSetupFixture();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  const p = paths(f.configPath);
  expect(readStudentIdKey(p.studentIdKey).length).toBe(32);
  expect(readEngineApiKey(p.engineKey).length).toBeGreaterThan(0);
  expect(existsSync(p.db)).toBe(true);
  const before = [readFileSync(p.studentIdKey, "utf8"), readFileSync(p.engineKey, "utf8")];
  const first = f.output();
  expect(first).toContain(p.studentIdKey);
  expect(first).toContain(p.engineKey);
  expect(first).toContain(`Copy the engine API key from ${p.engineKey} into the key file that Basalt reads with --api-key-file.`);
  expect(first).toContain(
    'Then restart the scheduled task that runs Basalt so Basalt reads the new key, ending all of its processes before starting it again. ' +
      "No reboot is needed.",
  );
  expect(first).not.toContain("Strata");
  expect(first).not.toContain("api_keys");
  f.clearOutput();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  expect(f.output()).toContain("already present");
  expect(f.output()).not.toContain("Copy the engine API key");
  expect(f.output()).not.toContain("restart the scheduled task");
  expect(f.output()).toContain("Basalt must already read this key with --api-key-file.");
  expect([readFileSync(p.studentIdKey, "utf8"), readFileSync(p.engineKey, "utf8")]).toEqual(before);
  for (const secret of before) expect(first + f.output()).not.toContain(secret.trim());
  if (process.platform !== "win32") expect(statSync(loadConfig(f.configPath).secrets_dir).mode & 0o777).toBe(0o700);
});

test("create-admin reads the ID from stdin, creates an admin, audits and prints a code", async () => {
  const f = await initialized();
  const { code, out } = await createAdmin(f);
  expect(code).toBe(0);
  expect(f.prompts).toEqual(["Student ID: "]);
  expect(out).toMatch(CODE);
  expect(out).toContain(new Date(f.clock.now() + 600_000).toISOString());
  expect(out).not.toContain("0000000");
  await withApp(f, async (ctx) => {
    const users = listUsers(ctx.db);
    expect(users.map((u) => [u.display_name, u.role, u.status])).toEqual([["Person A", "admin", "active"]]);
    expect(out).toContain(`account ${users[0]!.id}`);
    const audit = listAudit(ctx.db, { limit: 10 });
    expect(audit.map((e) => [e.action, e.actor_kind, e.target_id])).toEqual([
      ["user.created", "setup", String(users[0]!.id)],
      ["setup.admin_created", "setup", String(users[0]!.id)],
      ["setup.code_issued", "setup", String(users[0]!.id)],
    ]);
    expect(JSON.stringify(audit)).not.toContain(out.match(CODE)![0]);
    expect(verifyAuditChain(ctx.db).ok).toBe(true);
  });
});

test("the printed code enrolls a device", async () => {
  const f = await initialized();
  const { out } = await createAdmin(f);
  await withApp(f, async (ctx, app) => {
    const res = await call(app, "POST", "/api/device/enroll", { body: enrollBody(out.match(CODE)![0]) });
    expect(res.status).toBe(201);
    const body = EnrollResponse.parse(await res.json());
    expect(body.user.role).toBe("admin");
    // Enrolled with a code, as admin routes require (D-40).
    expect(listDevicesForUser(ctx.db, body.user.id).map((d) => d.enrolled_with_code)).toEqual([true]);
  });
});

test("create-admin rejects a student ID passed as an argument", async () => {
  const f = await initialized();
  for (const extra of [["--student-id", "0000000"], ["--student-id=0000000"], ["0000000"]]) {
    f.clearOutput();
    expect(await runSetup(["create-admin", "--config", f.configPath, "--name", "Person A", ...extra], f.io)).toBe(1);
    expect(f.output()).not.toContain("0000000");
  }
  expect(f.prompts).toEqual([]);
  await withApp(f, async (ctx) => expect(listUsers(ctx.db)).toEqual([]));
});

test("create-admin refuses a malformed or taken student ID without quoting it, and writes nothing", async () => {
  const f = await initialized();
  f.answers.push("00x0000");
  expect(await runSetup(["create-admin", "--config", f.configPath, "--name", "Person A"], f.io)).toBe(1);
  expect(f.output()).toContain("5 to 12 digits");
  expect(f.output()).not.toContain("00x0000");
  expect((await createAdmin(f)).code).toBe(0);
  f.clearOutput();
  expect((await createAdmin(f)).code).toBe(1);
  expect(f.output()).toContain("already has this student ID");
  await withApp(f, async (ctx) => {
    expect(listUsers(ctx.db).length).toBe(1);
    expect(listAudit(ctx.db, { limit: 10 }).length).toBe(3);
  });
});

test("create-admin before init fails without creating a database", async () => {
  const f = createSetupFixture();
  f.answers.push("0000000");
  expect(await runSetup(["create-admin", "--config", f.configPath, "--name", "Person A"], f.io)).toBe(1);
  expect(f.output()).toContain("init");
  expect(existsSync(paths(f.configPath).db)).toBe(false);
});

test("issue-code works for an existing admin when no admin device remains", async () => {
  const f = await initialized();
  const { out } = await createAdmin(f);
  const userId = await withApp(f, async (ctx, app) => {
    expect((await call(app, "POST", "/api/device/enroll", { body: enrollBody(out.match(CODE)![0]) })).status).toBe(201);
    const id = listUsers(ctx.db)[0]!.id;
    for (const d of listDevicesForUser(ctx.db, id)) removeDevice(ctx, d.id, { kind: "setup" });
    expect(listDevicesForUser(ctx.db, id)).toEqual([]);
    return id;
  });
  f.clearOutput();
  expect(await runSetup(["issue-code", "--config", f.configPath, "--user", String(userId)], f.io)).toBe(0);
  const code = f.output().match(CODE)![0];
  expect(f.output()).toContain(new Date(f.clock.now() + 600_000).toISOString());
  await withApp(f, async (ctx, app) => {
    expect((await call(app, "POST", "/api/device/enroll", { body: enrollBody(code) })).status).toBe(201);
    expect(listAudit(ctx.db, { limit: 20 }).filter((e) => e.action === "setup.code_issued").length).toBe(2);
  });
});

test("issue-code refuses an unknown account and a malformed id", async () => {
  const f = await initialized();
  for (const user of ["99", "abc", "0", "1.5"]) {
    f.clearOutput();
    expect(await runSetup(["issue-code", "--config", f.configPath, "--user", user], f.io)).toBe(1);
    expect(f.output()).not.toMatch(CODE);
  }
});

test("unknown subcommands and missing flags print usage and exit 1", async () => {
  const f = await initialized();
  for (const argv of [[], ["nope"], ["init"], ["create-admin", "--config", f.configPath], ["issue-code", "--config", f.configPath], ["import-roster", "--config", f.configPath], ["init", "--config", f.configPath, "--user", "1"], ["init", "--config", f.configPath, "extra"]]) {
    f.clearOutput();
    expect(await runSetup(argv, f.io)).toBe(1);
    expect(f.output()).toContain("usage:");
  }
});

test("init refuses to create a new student ID key beside a database that has accounts", async () => {
  const f = await initialized();
  expect((await createAdmin(f)).code).toBe(0);
  const p = paths(f.configPath);
  rmSync(p.studentIdKey);
  f.clearOutput();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(1);
  expect(f.output()).toContain(p.studentIdKey);
  expect(f.output()).toContain("restore the original key");
  expect(existsSync(p.studentIdKey)).toBe(false);
});

test("init creates the key beside an existing database with no accounts", async () => {
  const f = await initialized();
  rmSync(paths(f.configPath).studentIdKey);
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  expect(existsSync(paths(f.configPath).studentIdKey)).toBe(true);
});

test("readLineFrom settles when input ends without a newline", async () => {
  const read = async (chunks: string[]) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const answer = readLineFrom(input, output, "Student ID: ");
    for (const c of chunks) input.write(c);
    input.end();
    return answer;
  };
  expect(await read([])).toBe("");
  expect(["", "0000001"]).toContain(await read(["0000001"]));
  expect(await read(["0000001\n", "ignored\n"])).toBe("0000001");
});

test("an empty answer fails the student ID check", async () => {
  const f = await initialized();
  f.answers.push("");
  expect(await runSetup(["create-admin", "--config", f.configPath, "--name", "Person A"], f.io)).toBe(1);
  expect(f.output()).toContain("5 to 12 digits");
});

test("hasHighIntegrity reads the High Mandatory Level SID from whoami /groups", () => {
  const head = "GROUP INFORMATION\r\n-----------------\r\n\r\nGroup Name                           Type             SID          Attributes\r\n";
  const high = head + "BUILTIN\\Administrators               Alias            S-1-5-32-544 Mandatory group, Enabled by default, Enabled group, Group owner\r\nMandatory Label\\High Mandatory Level Label            S-1-16-12288\r\n";
  const medium = head + "BUILTIN\\Administrators               Alias            S-1-5-32-544 Group used for deny only\r\nMandatory Label\\Medium Mandatory Level Label            S-1-16-8192\r\n";
  expect(hasHighIntegrity(high)).toBe(true);
  expect(hasHighIntegrity(medium)).toBe(false);
  expect(hasHighIntegrity("")).toBe(false);
  // Not a prefix match on a longer SID.
  expect(hasHighIntegrity(head + "Label S-1-16-122880\r\n")).toBe(false);
});

test("isElevated on Windows runs System32 whoami.exe by absolute path and needs exit 0 and the High SID", () => {
  const HIGH = "Mandatory Label\\High Mandatory Level Label S-1-16-12288\r\n";
  const MEDIUM = "Mandatory Label\\Medium Mandatory Level Label S-1-16-8192\r\n";
  const calls: Array<[string, string[]]> = [];
  const runner = (status: number | null, stdout: string): RunCommand => (cmd, args) => {
    calls.push([cmd, args]);
    return { status, stdout };
  };
  expect(isElevated("win32", runner(0, HIGH))).toBe(true);
  expect(calls[0]![0].endsWith("System32\\whoami.exe")).toBe(true);
  expect(calls[0]![1]).toEqual(["/groups"]);
  expect(isElevated("win32", runner(1, HIGH))).toBe(false);
  expect(isElevated("win32", runner(null, HIGH))).toBe(false);
  expect(isElevated("win32", runner(0, MEDIUM))).toBe(false);
  expect(isElevated("win32", () => { throw new Error("spawn failed"); })).toBe(false);
  // The Windows branch never consults getuid.
  expect(isElevated("win32", runner(0, MEDIUM), () => 0)).toBe(false);
});

test("isElevated elsewhere follows getuid and runs nothing", () => {
  const never: RunCommand = () => {
    throw new Error("must not run");
  };
  expect(isElevated("darwin", never, () => 0)).toBe(true);
  expect(isElevated("linux", never, () => 1000)).toBe(false);
  // No getuid, as on a platform without one.
  expect(isElevated("linux", never, () => undefined)).toBe(false);
});

test("Review Focus 1: a link at data_dir or above it is refused, also before the folder exists", () => {
  const { dir } = createSetupFixture();
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "linked"), "junction");
  symlinkSync(join(dir, "gone"), join(dir, "dangling"), "junction");
  refuseLinkedDataDir(join(dir, "real"));
  refuseLinkedDataDir(join(dir, "real", "new", "data"));
  for (const name of ["linked", join("linked", "data"), "dangling", join("dangling", "data")]) expect(() => refuseLinkedDataDir(join(dir, name)), name).toThrow("may be a link");
});

test.skipIf(process.platform !== "win32")("every command that opens the database refuses a junction at data_dir on Windows", async () => {
  const f = createSetupFixture();
  const target = join(f.dir, "target");
  mkdirSync(target);
  symlinkSync(target, loadConfig(f.configPath).data_dir, "junction");
  for (const argv of [["init"], ["create-admin", "--name", "Person A"], ["issue-code", "--user", "1"], ["import-roster", join(f.dir, "staff.csv")]]) {
    f.clearOutput();
    expect(await runSetup([argv[0]!, "--config", f.configPath, ...argv.slice(1)], f.io)).toBe(1);
    expect(f.output()).toContain("may be a link");
  }
  expect(readdirSync(target)).toEqual([]);
});

test("install-release needs its options, and runs only where Windows is", async () => {
  const f = createSetupFixture();
  for (const argv of [["--config", f.configPath], ["--config", f.configPath, "--release-dir", "r", "more"], ["--config", f.configPath, "--release-dir", "r", "--dry-run"]]) {
    f.clearOutput();
    expect(await runSetup(["install-release", ...argv], f.io)).toBe(1);
    expect(f.output()).toStartWith("usage:");
  }
  f.clearOutput();
  expect(await runSetup(["install-release", "--config", f.configPath, "--release-dir", "r", "--allow-older"], f.io)).toBe(1);
  expect(f.output()).toBe("install-release runs only on Windows.\n");
});
