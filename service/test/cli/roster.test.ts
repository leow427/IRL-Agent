import { afterEach, expect, test } from "bun:test";
import { mkdirSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, posix, resolve, win32 } from "node:path";
import { createApp } from "../../src/http/app";
import { ApiError } from "../../src/errors";
import { disableUser, getUser, listUsers, updateUser } from "../../src/identity/users";
import { importRoster, parseRoster, ROSTER_MAX_BYTES, ROSTER_MAX_ROWS } from "../../src/cli/roster";
import { openContext, runSetup } from "../../src/cli/setup";
import { isInside, loadConfig } from "../../src/config";
import { listAudit, verifyAuditChain } from "../../src/records/audit";
import { call, cleanupSetupFixtures, createSetupFixture, createTestContext } from "../support/harness";
import { cleanupTestDbs } from "../support/test-db";

afterEach(() => {
  cleanupTestDbs();
  cleanupSetupFixtures();
});

const HEADER = "display_name,student_id,role\n";
const TWO_PEOPLE = `${HEADER}Person A,0000000,staff\nPerson B,0000001,admin\n`;
const IDS = ["0000000", "0000001"];

test("parses quoted names, CRLF, a UTF-8 byte order mark and blank lines", () => {
  const { rows, errors } = parseRoster('﻿display_name,student_id,role\r\n"Person, A",0000000,staff\r\n\r\nPerson B,0000001,ADMIN\r\n');
  expect(errors).toEqual([]);
  expect(rows.map((r) => [r.line, r.displayName, r.role])).toEqual([
    [2, "Person, A", "staff"],
    [4, "Person B", "admin"],
  ]);
  expect(rows.map((r) => r.studentId)).toEqual(IDS);
});

test("parses a case-insensitive header, trimmed fields and doubled quotes", () => {
  const { rows, errors } = parseRoster(' Display_Name , STUDENT_ID ,Role\n  "Person ""A"""  , 0000000 , Staff \n');
  expect(errors).toEqual([]);
  expect(rows).toEqual([{ line: 2, displayName: 'Person "A"', studentId: "0000000", role: "staff" }]);
});

test("reports bad rows by line and reason only", () => {
  expect(parseRoster("name,student_id,role\nPerson A,0000000,staff\n").errors).toEqual([{ line: 1, reason: "header" }]);
  expect(parseRoster("").errors).toEqual([{ line: 1, reason: "header" }]);
  const text = [
    "display_name,student_id,role",
    "Person A,0000000",
    "Person B,00x0000,staff",
    "Person C,0000001,owner",
    ",0000001,staff",
    "Person D,0000000,staff",
    '"Person E,0000001,staff',
    'Per"son F,0000001,staff',
    '"Person" G,0000001,staff',
    `${"x".repeat(81)},0000001,staff`,
    "Person H,0000001,staff,extra",
    "Person I,0000001,staff",
    "Person J, 0000001 ,admin",
  ].join("\n");
  const { rows, errors } = parseRoster(text);
  expect(errors).toEqual([
    { line: 2, reason: "columns" },
    { line: 3, reason: "student_id" },
    { line: 4, reason: "role" },
    { line: 5, reason: "display_name" },
    { line: 7, reason: "quoting" },
    { line: 8, reason: "quoting" },
    { line: 9, reason: "quoting" },
    { line: 10, reason: "display_name" },
    { line: 11, reason: "columns" },
    { line: 12, reason: "duplicate_in_file" },
    { line: 13, reason: "duplicate_in_file" },
  ]);
  // Only rows that pass every other check take part in the duplicate check.
  expect(rows).toEqual([{ line: 6, displayName: "Person D", studentId: "0000000", role: "staff" }]);
  expect(parseRoster(`${HEADER}A,0000000,staff\nB,0000000,staff\n`).errors).toEqual([
    { line: 2, reason: "duplicate_in_file" },
    { line: 3, reason: "duplicate_in_file" },
  ]);
  // Never a field value in an error.
  expect(JSON.stringify(errors)).not.toContain("0000");
});

test("quoted fields are trimmed after unquoting", () => {
  const { rows, errors } = parseRoster(`${HEADER}"  Person A  ", "0000000" ," Admin "\n"   ",0000001,staff\n`);
  expect(rows).toEqual([{ line: 2, displayName: "Person A", studentId: "0000000", role: "admin" }]);
  expect(errors).toEqual([{ line: 3, reason: "display_name" }]);
});

test("a name with a replacement character, from a file that is not UTF-8, is a display_name error", () => {
  // "Jos\xE9" saved as Windows-1252, as Excel's plain CSV does, decodes to "Jos\uFFFD".
  const bytes = Buffer.concat([Buffer.from(`${HEADER}Jos`), Buffer.from([0xe9]), Buffer.from(",0000000,staff\n")]);
  expect(parseRoster(bytes.toString("utf8")).errors).toEqual([{ line: 2, reason: "display_name" }]);
});

test("a file over the byte or row limit is one too_large error at line 0", () => {
  expect(parseRoster(HEADER + "x".repeat(ROSTER_MAX_BYTES))).toEqual({ rows: [], errors: [{ line: 0, reason: "too_large" }] });
  const rows = (n: number) => HEADER + Array.from({ length: n }, (_, i) => `P${i},${String(i).padStart(7, "0")},staff`).join("\n");
  expect(parseRoster(rows(ROSTER_MAX_ROWS)).rows.length).toBe(ROSTER_MAX_ROWS);
  expect(parseRoster(rows(ROSTER_MAX_ROWS + 1))).toEqual({ rows: [], errors: [{ line: 0, reason: "too_large" }] });
});

function rosterFixture(text: string) {
  const f = createSetupFixture();
  const file = join(f.dir, "roster.csv");
  writeFileSync(file, text);
  return { ...f, file };
}

async function initAndImport(text: string, extra: string[] = []) {
  const f = rosterFixture(text);
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  f.clearOutput();
  const code = await runSetup(["import-roster", "--config", f.configPath, ...extra, f.file], f.io);
  return { ...f, code };
}

function withContext<T>(configPath: string, clock: Parameters<typeof openContext>[1], fn: (ctx: ReturnType<typeof openContext>) => T): T {
  const ctx = openContext(loadConfig(configPath), clock);
  try {
    return fn(ctx);
  } finally {
    ctx.db.close();
  }
}

test("a file with any rejected row imports nothing and exits 1", async () => {
  const f = await initAndImport(`${HEADER}Person A,0000000,staff\nPerson B,0000001,owner\n`);
  expect(f.code).toBe(1);
  expect(f.output()).toContain("line 3: role");
  expect(f.output()).toContain("Nothing was imported");
  for (const id of IDS) expect(f.output()).not.toContain(id);
  withContext(f.configPath, f.clock, (ctx) => {
    expect(listUsers(ctx.db)).toEqual([]);
    expect(listAudit(ctx.db, { limit: 10 })).toEqual([]);
  });
});

test("import creates staff and admin accounts and reports counts only", async () => {
  const f = await initAndImport(TWO_PEOPLE);
  expect(f.code).toBe(0);
  const out = f.output();
  expect(out).toContain("rows read: 2");
  expect(out).toContain("created: 1 staff, 1 admin");
  expect(out).toContain("already present: 0");
  const users = withContext(f.configPath, f.clock, (ctx) => listUsers(ctx.db));
  expect(users.map((u) => [u.display_name, u.role])).toEqual([
    ["Person A", "staff"],
    ["Person B", "admin"],
  ]);
  const admin = users[1]!;
  expect(out).toContain(`issue-code --config <path> --user ${admin.id}`);
  expect(out).toContain("must stay outside the repository");
  for (const id of IDS) expect(out).not.toContain(id);
  const audit = withContext(f.configPath, f.clock, (ctx) => JSON.stringify(listAudit(ctx.db, { limit: 10 }).map((e) => e.details)));
  for (const id of IDS) expect(audit).not.toContain(id);
  // runSetup closed the database. 0000000 may appear only inside the all-zero genesis hash of the audit chain.
  const dataDir = loadConfig(f.configPath).data_dir;
  for (const name of ["irl.db", "irl.db-wal"]) {
    const path = join(dataDir, name);
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path, "latin1");
    expect(bytes).not.toContain("0000001");
    expect(bytes).not.toMatch(/(?<!0)0000000(?!0)/);
  }
});

test("importRoster logs nothing that holds a student ID", () => {
  const t = createTestContext();
  const report = importRoster(t.ctx, parseRoster(TWO_PEOPLE).rows, { dryRun: false });
  expect(report).toMatchObject({ rowsRead: 2, createdStaff: 1, createdAdmin: 1, alreadyPresent: 0, errors: [], dryRun: false });
  for (const id of IDS) expect(t.logLines.join("\n")).not.toContain(id);
  expect(report.adminUserIds.map((id) => getUser(t.ctx.db, id)?.role)).toEqual(["admin"]);
});

test("a rejected non-UTF-8 file imports nothing", async () => {
  const f = rosterFixture("");
  writeFileSync(f.file, Buffer.concat([Buffer.from(`${HEADER}Jos`), Buffer.from([0xe9]), Buffer.from(",0000000,staff\n")]));
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, f.file], f.io)).toBe(1);
  expect(f.output()).toContain("line 2: display_name");
  withContext(f.configPath, f.clock, (ctx) => expect(listUsers(ctx.db)).toEqual([]));
});

test("importRoster is all or nothing: a later failing row leaves no accounts and no audit rows", () => {
  const t = createTestContext();
  // Hand-made rows that bypass parseRoster: the empty name makes createUser throw on the second row.
  const row = { line: 2, displayName: "Person A", studentId: "0000000", role: "staff" as const };
  expect(() => importRoster(t.ctx, [row, { line: 3, displayName: "", studentId: "0000001", role: "admin" }], { dryRun: false })).toThrow(ApiError);
  expect(listUsers(t.ctx.db)).toEqual([]);
  expect(listAudit(t.ctx.db, { limit: 10 })).toEqual([]);
});

test("re-running the same file creates nothing and reports every row as already present", async () => {
  const f = await initAndImport(TWO_PEOPLE);
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, f.file], f.io)).toBe(0);
  expect(f.output()).toContain("created: 0 staff, 0 admin");
  expect(f.output()).toContain("already present: 2");
  expect(f.output()).not.toContain("issue-code");
  withContext(f.configPath, f.clock, (ctx) => expect(listUsers(ctx.db).length).toBe(2));
});

test("PA-438: after a corrected student ID, a file with the old one imports nothing and a file with the new one changes nothing", async () => {
  const f = await initAndImport(TWO_PEOPLE);
  withContext(f.configPath, f.clock, (ctx) => updateUser(ctx, listUsers(ctx.db).find((u) => u.role === "staff")!.id, { studentId: "0000005" }, { kind: "setup" }));
  const state = () => withContext(f.configPath, f.clock, (ctx) => [listUsers(ctx.db), listAudit(ctx.db, { limit: 100 })]);
  const before = state();
  for (const extra of [["--dry-run"], []]) {
    f.clearOutput();
    expect(await runSetup(["import-roster", "--config", f.configPath, ...extra, f.file], f.io)).toBe(1);
    expect(f.output()).toContain(
      "line 2: name_in_use\nname_in_use: an active account has this name and another student ID. If it is the same person, correct the ID in the file or on the People screen. " +
        "If not, take the row out and add them on the People screen. Do not change the name.\nNothing was imported: 1 problem found.",
    );
    expect(f.output()).not.toMatch(/000000\d|Person/);
    expect(state()).toEqual(before);
  }
  // Another number of spaces, or another case, is still the same name.
  writeFileSync(f.file, `${HEADER}person   a,0000000,staff\n`);
  expect(await runSetup(["import-roster", "--config", f.configPath, f.file], f.io)).toBe(1);
  writeFileSync(f.file, TWO_PEOPLE.replace("0000000", "0000005"));
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, f.file], f.io)).toBe(0);
  expect(f.output()).toContain("already present: 2");
  expect(state()[0]).toEqual(before[0]!);
});

test("PA-438: two new people of one name are both created, and the name of a disabled account is free", async () => {
  const f = await initAndImport(`${HEADER}Person A,0000000,staff\nperson a,0000001,staff\n`);
  expect(f.code).toBe(0);
  withContext(f.configPath, f.clock, (ctx) => listUsers(ctx.db).forEach((u) => disableUser(ctx, u.id, { kind: "setup" })));
  expect(await runSetup(["import-roster", "--config", f.configPath, f.file], f.io)).toBe(0);
});

test("an imported admin cannot enroll without a one-time code and can with one", async () => {
  const f = await initAndImport(TWO_PEOPLE);
  const adminId = withContext(f.configPath, f.clock, (ctx) => listUsers(ctx.db).find((u) => u.role === "admin")!.id);
  f.clearOutput();
  expect(await runSetup(["issue-code", "--config", f.configPath, "--user", String(adminId)], f.io)).toBe(0);
  const code = f.output().match(/[0-9A-Z]{4}-[0-9A-Z]{4}/)![0];
  const ctx = openContext(loadConfig(f.configPath), f.clock);
  try {
    const app = createApp(ctx);
    const body = { student_id: "0000001", device_name: "laptop", platform: "macos" };
    const without = await call(app, "POST", "/api/device/enroll", { body });
    expect(without.status).toBe(401);
    expect(((await without.json()) as { error: { code: string } }).error.code).toBe("enrollment_failed");
    const withCode = await call(app, "POST", "/api/device/enroll", { body: { ...body, code } });
    expect(withCode.status).toBe(201);
  } finally {
    ctx.db.close();
  }
});

test("--dry-run validates and counts but writes nothing", async () => {
  const f = await initAndImport(TWO_PEOPLE, ["--dry-run"]);
  expect(f.code).toBe(0);
  expect(f.output()).toContain("would create: 1 staff, 1 admin");
  expect(f.output()).toContain("Dry run");
  withContext(f.configPath, f.clock, (ctx) => {
    expect(listUsers(ctx.db)).toEqual([]);
    expect(listAudit(ctx.db, { limit: 10 })).toEqual([]);
  });
  // A rejected row still exits 1 in a dry run.
  writeFileSync(f.file, `${HEADER}Person A,0000000,owner\n`);
  expect(await runSetup(["import-roster", "--config", f.configPath, "--dry-run", f.file], f.io)).toBe(1);
});

test("--dry-run after an import counts existing accounts as already present", async () => {
  const f = await initAndImport(TWO_PEOPLE);
  const before = withContext(f.configPath, f.clock, (ctx) => listAudit(ctx.db, { limit: 100 }).length);
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, "--dry-run", f.file], f.io)).toBe(0);
  expect(f.output()).toContain("would create: 0 staff, 0 admin");
  expect(f.output()).toContain("already present: 2");
  withContext(f.configPath, f.clock, (ctx) => {
    expect(listAudit(ctx.db, { limit: 100 }).length).toBe(before);
    expect(listUsers(ctx.db).length).toBe(2);
  });
});

test("a roster file inside the repository is refused", async () => {
  const f = createSetupFixture();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  f.clearOutput();
  // Never created: the refusal comes before any read.
  const inRepo = resolve(import.meta.dirname, "../../../roster-test-never-created.csv");
  expect(await runSetup(["import-roster", "--config", f.configPath, inRepo], f.io)).toBe(1);
  expect(f.output()).toContain("inside the repository");
  // Also when reached through a relative path with ..
  const relative = join(import.meta.dirname, "..", "..", "src", "..", "..", "roster-x.csv");
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, relative], f.io)).toBe(1);
  expect(f.output()).toContain("inside the repository");
});

test("a roster file in a copy of the repository without Git, as the runbooks put it on the workstation, is refused", async () => {
  const f = createSetupFixture();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  mkdirSync(join(f.dir, "copy/docs"), { recursive: true });
  writeFileSync(join(f.dir, "copy/bun.lock"), "");
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, join(f.dir, "copy/docs/roster.csv")], f.io)).toBe(1);
  expect(f.output()).toContain("inside the repository");
});

test.skipIf(process.platform === "win32")("a symbolic link to a file inside the repository is refused", async () => {
  const f = createSetupFixture();
  expect(await runSetup(["init", "--config", f.configPath], f.io)).toBe(0);
  const link = join(f.dir, "roster-link.csv");
  symlinkSync(resolve(import.meta.dirname, "../../package.json"), link);
  f.clearOutput();
  expect(await runSetup(["import-roster", "--config", f.configPath, link], f.io)).toBe(1);
  expect(f.output()).toContain("inside the repository");
});

test("isInside compares paths, and a path on another drive is outside", () => {
  expect(isInside("/repo", "/repo/roster.csv", posix)).toBe(true);
  expect(isInside("/repo", "/repo", posix)).toBe(true);
  expect(isInside("/repo", "/repo/..roster.csv", posix)).toBe(true);
  expect(isInside("/repo", "/other/roster.csv", posix)).toBe(false);
  expect(isInside("/repo", "/repo-old/roster.csv", posix)).toBe(false);
  expect(isInside("C:\\repo", "C:\\Repo\\roster.csv", win32)).toBe(true);
  expect(isInside("C:\\repo", "D:\\repo\\roster.csv", win32)).toBe(false);
});

test("import-roster requires local administrator rights", async () => {
  const f = rosterFixture(TWO_PEOPLE);
  expect(await runSetup(["import-roster", "--config", f.configPath, f.file], { ...f.io, isElevated: () => false })).toBe(2);
  expect(f.output()).toBe("This command requires local administrator rights.\n");
});

test("each created account is audited as user.created, with one setup.roster_imported summary", async () => {
  const f = await initAndImport(TWO_PEOPLE);
  withContext(f.configPath, f.clock, (ctx) => {
    const audit = listAudit(ctx.db, { limit: 10 });
    expect(audit.map((e) => [e.action, e.actor_kind])).toEqual([
      ["user.created", "setup"],
      ["user.created", "setup"],
      ["setup.roster_imported", "setup"],
    ]);
    expect(audit[2]!.details).toEqual({ rows_read: 2, created_staff: 1, created_admin: 1, already_present: 0 });
    expect(verifyAuditChain(ctx.db).ok).toBe(true);
  });
});
