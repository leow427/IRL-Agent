import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { AdminSystemResponse, RunBackupResponse, type Run } from "@irl/shared";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../src/db/sqlite";
import { BACKUP_DEADLINE_MS, BACKUP_GIVE_UP_MS, backupName, backupsToDelete, BACKUP_WORK_DIR, installBackups, keyId, keysBackupName, type Backups } from "../../src/ops/backup";
import { appendAudit, verifyAuditChain } from "../../src/records/audit";
import { decrypted, encrypted, HEADER } from "../support/fake-age";
import { FakeClock } from "../support/fake-clock";
import { call, createTestContext, seedDevice, seedUser, TEST_STUDENT_ID_KEY } from "../support/harness";
import { openTestDb, reopenTestDb } from "../support/test-db";
import { until } from "../support/wait";

const HOUR = 3_600_000;
const TZ = "America/Chicago";
const ID = keyId(TEST_STUDENT_ID_KEY);
const KEYS_BACKUP_FILE = keysBackupName(ID);
const nameOf = (day: string, time: string, id = ID) => `irl-backup-${day}-${time}-${id}.db.age`;
const KEYS = ["age1pq1qqqq", "age1pq1zzzz"];
const AGE = "C:\\irl\\age.exe";
/** 2026-12-12 at 2:30 AM in the lab. */
const NIGHT = Date.UTC(2026, 11, 12, 8, 30);

let root = "";
let dest = "";
let testDb: ReturnType<typeof openTestDb>;
let t: ReturnType<typeof createTestContext>;
let clock: FakeClock;
let backups: Backups;
/** What the fake age does instead of encrypting, and what it was given. */
let age: (file: string, signal: AbortSignal) => Promise<number> | number | undefined;
let runs: { args: readonly string[]; plain: Uint8Array; workCopy: boolean }[];

const decrypt = (file: string) => decrypted(readFileSync(join(dest, file)));
const run: Run = async (cmd, args, o) => {
  expect(cmd).toBe(AGE);
  const file = args.at(-1)!;
  runs.push({ args, plain: o!.stdin!, workCopy: existsSync(work()) });
  const status = await age(file, o!.signal!);
  if (status !== undefined) return { status, stdout: "", stderr: `secret detail ${file}` };
  writeFileSync(file, encrypted(o!.stdin!));
  return { status: 0, stdout: "", stderr: "" };
};
const work = () => join(testDb.dir, BACKUP_WORK_DIR);
const files = () => readdirSync(dest).sort();
const rows = () => t.ctx.db.all<{ ok: number; file: string | null; error: string | null }>("SELECT ok, file, error FROM backup_runs ORDER BY id");
const setUp = (configured = true) => {
  t = createTestContext(configured ? { backup: { destination_dir: dest, recipients: KEYS, age_path: AGE } } : {}, { testDb, clock });
  backups = installBackups(t.ctx, { run });
};
/** Replaces the copy of the database until the returned function runs. */
function onVacuum(fn: (real: () => void, file: string) => void): () => void {
  const { db } = t.ctx;
  const { run: real } = db;
  db.run = (sql, ...p) => {
    if (!sql.startsWith("VACUUM")) return real(sql, ...p);
    fn(() => real(sql, ...p), String(p[0]));
    return { changes: 0, lastInsertRowid: 0 };
  };
  return () => void (db.run = real);
}
/** Waits for the end of a run, which clears its deadline. */
const idle = () => until(() => !clock.timerDelays().includes(BACKUP_DEADLINE_MS));
/** Moves on hour by hour, letting each run end. */
async function hours(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    clock.advance(HOUR);
    await idle();
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "irl-backup-"));
  dest = join(root, "destination");
  mkdirSync(dest);
  testDb = openTestDb();
  clock = new FakeClock(NIGHT);
  age = () => undefined;
  runs = [];
  setUp();
});
afterEach(() => {
  backups.stop();
  t.cleanup();
  rmSync(root, { recursive: true, force: true });
});

test("the first check after 3:00 AM writes the database and the student ID key, encrypted to every recipient, and leaves no plain copy", async () => {
  seedUser(t.ctx, { displayName: "Person A" });
  backups.start();
  await idle();
  expect(files()).toEqual([]);
  await hours(1);
  const name = nameOf("2026-12-12", "0330");
  expect(files()).toEqual([name, KEYS_BACKUP_FILE]);
  expect(runs.map((r) => r.args)).toEqual([name, KEYS_BACKUP_FILE].map((f) => ["-e", "-r", KEYS[0]!, "-r", KEYS[1]!, "-o", join(dest, `${f}.partial`)]));
  // Gone before the tool starts, so stopping the service during the encryption leaves nothing.
  expect(runs.map((r) => r.workCopy)).toEqual([false, false]);
  expect(existsSync(work())).toBe(false);
  expect(Buffer.from(decrypt(KEYS_BACKUP_FILE)).toString()).toBe(Buffer.from(TEST_STUDENT_ID_KEY).toString("hex"));

  const restored = join(root, "restored.db");
  writeFileSync(restored, decrypt(name));
  const db = openDb(restored);
  expect(db.get<{ display_name: string }>("SELECT display_name FROM users")).toEqual({ display_name: "Person A" });
  // A restore tells from the copy itself which key it needs.
  expect(db.get<{ application_id: number }>("PRAGMA application_id")!.application_id >>> 0).toBe(parseInt(ID, 16));
  expect(verifyAuditChain(db)).toMatchObject({ ok: true });
  db.close();

  expect(backups.state()).toEqual({ state: "ok", at: new Date(clock.now()).toISOString(), file: name });
  const log = t.logLines.join("\n");
  expect(log).toContain("backup.written");
  for (const secret of [...KEYS, dest, testDb.dir]) expect(log).not.toContain(JSON.stringify(secret).slice(1, -1));
  // Once per lab day.
  await hours(23);
  expect(rows()).toHaveLength(1);
  await hours(1);
  expect(rows()).toHaveLength(2);
});

test("a backup made before 3:00 AM does not replace the nightly one, and a restart on the same day makes no second one", async () => {
  await backups.request({ kind: "setup" });
  backups.start();
  await hours(1);
  expect(rows()).toHaveLength(2);
  backups.stop();
  testDb = reopenTestDb(testDb);
  setUp();
  backups.start();
  await hours(5);
  expect(rows()).toHaveLength(2);
});

test("one nightly backup is made on each day whose clock changes", async () => {
  // 2026-03-08 loses the hour from 2:00 AM, and 2026-11-01 repeats the one from 1:00 AM.
  for (const [start, day] of [[Date.UTC(2026, 2, 8, 6, 15), "2026-03-08"], [Date.UTC(2026, 10, 1, 5, 15), "2026-11-01"]] as const) {
    clock.jump(start - clock.now());
    t.ctx.db.run("DELETE FROM backup_runs");
    backups.start();
    await idle();
    await hours(day === "2026-03-08" ? 22 : 24);
    expect(rows()).toEqual([{ ok: 1, file: nameOf(day, "0315"), error: null }]);
    backups.stop();
    t.ctx.db.run("DELETE FROM backup_runs");
    setUp();
  }
});

test("a failed backup leaves neither a plain copy nor a final name, says why, and is tried again an hour later", async () => {
  const halfway = (file: string) => (writeFileSync(file, HEADER), 1);
  const cases: [string, typeof age][] = [
    ["stops halfway", halfway],
    ["false success", (file) => (writeFileSync(file, HEADER), 0)],
    ["cut short by one byte", (file) => (writeFileSync(file, encrypted(runs.at(-1)!.plain).subarray(1)), 0)],
    ["cut short after its content", (file) => (writeFileSync(file, encrypted(runs.at(-1)!.plain).subarray(0, -16)), 0)],
    ["a key file cut short", (file) => (file.includes("keys") ? (writeFileSync(file, encrypted(runs.at(-1)!.plain).subarray(0, -1)), 0) : undefined)],
    ["no age header", (file) => (writeFileSync(file, Buffer.alloc(2 ** 20)), 0)],
    ["writes nothing", () => 127],
    ["only the key file fails", (file) => (file.includes("keys") ? halfway(file) : undefined)],
  ];
  for (const [name, fake] of cases) {
    age = fake;
    expect([name, await backups.request({ kind: "setup" })]).toEqual([name, { ok: false, error: "encrypt_failed" }]);
    expect([name, files(), existsSync(work())]).toEqual([name, [], false]);
  }
  expect(t.logLines.join("\n")).not.toContain("secret detail");
  age = halfway;
  backups.start();
  await hours(1);
  expect(rows().at(-1)).toEqual({ ok: 0, file: null, error: "encrypt_failed" });
  age = () => undefined;
  await hours(1);
  expect(files()).toContain(nameOf("2026-12-12", "0430"));
});

test("a copy that fails its check is not encrypted", async () => {
  const damages: ((file: string) => void)[] = [
    (file) => {
      const bytes = readFileSync(file);
      writeFileSync(file, bytes.fill(0x55, 4096));
    },
    (file) => {
      const copy = new Database(file);
      copy.run("PRAGMA user_version = 1");
      copy.close();
    },
    (file) => writeFileSync(file, "not a database"),
    // An index that lacks a row of its table, which quick_check does not see.
    (file) => {
      const copy = new Database(file);
      for (const sql of ["CREATE TABLE a (x)", "CREATE INDEX a_x ON a (x) WHERE x > 5", "INSERT INTO a VALUES (1)"]) copy.run(sql);
      copy.close();
      const bytes = readFileSync(file);
      // The index now claims the row it left out.
      bytes.write("0", bytes.indexOf("WHERE x > 5") + "WHERE x > ".length);
      writeFileSync(file, bytes);
    },
  ];
  for (const damage of damages) {
    const restore = onVacuum((real, file) => (real(), damage(file)));
    expect(await backups.request({ kind: "setup" })).toEqual({ ok: false, error: "check_failed" });
    expect([runs, files(), existsSync(work())]).toEqual([[], [], false]);
    restore();
  }
});

test("a copy that cannot be made is a failed snapshot", async () => {
  onVacuum((_, file) => {
    writeFileSync(file, "half a copy");
    throw new Error("disk full");
  });
  expect(await backups.request({ kind: "setup" })).toEqual({ ok: false, error: "snapshot_failed" });
  expect([files(), existsSync(work())]).toEqual([[], false]);
});

test("a destination that is missing is said, and no plain copy is made", async () => {
  rmSync(dest, { recursive: true });
  expect(await backups.request({ kind: "setup" })).toEqual({ ok: false, error: "destination_unavailable" });
  expect([runs, existsSync(work()), existsSync(dest)]).toEqual([[], false, false]);
});

test("the next start deletes the plain copy a crash left, even once backups are turned off, and the next run the partial files", async () => {
  const leave = () => (mkdirSync(work()), writeFileSync(join(work(), "irl.db"), "plain"));
  for (const f of [`${nameOf("2026-12-11", "0300")}.partial`, `${KEYS_BACKUP_FILE}.partial`, "notes.partial"]) writeFileSync(join(dest, f), "");
  leave();
  backups.start();
  expect(existsSync(work())).toBe(false);
  await hours(1);
  expect(files()).toEqual([nameOf("2026-12-12", "0330"), KEYS_BACKUP_FILE, "notes.partial"]);
  backups.stop();
  setUp(false);
  leave();
  backups.start();
  expect(existsSync(work())).toBe(false);
  expect(backups.state()).toEqual({ state: "not_set_up" });
});

test("an encryption that hangs is ended after the deadline, and stop() ends one without touching the database again", async () => {
  const hang = (_: string, signal: AbortSignal) => new Promise<number>((resolve) => signal.addEventListener("abort", () => resolve(0)));
  age = hang;
  const slow = backups.request({ kind: "setup" });
  await until(() => runs.length === 1);
  clock.advance(BACKUP_DEADLINE_MS);
  expect(await slow).toEqual({ ok: false, error: "encrypt_failed" });

  // During the encryption, and before the database is copied.
  for (const [reached, error] of [[2, "encrypt_failed"], [0, "destination_unavailable"]] as const) {
    // The scheduler has a timer of its own (PA-431).
    const timers = clock.pendingTimers();
    const stopped = backups.request({ kind: "setup" });
    if (reached) await until(() => runs.length === reached);
    backups.stop();
    const { db } = t.ctx;
    const { transaction, run: write } = db;
    db.transaction = db.run = () => {
      throw new Error("the database is closed");
    };
    expect(await stopped).toEqual({ ok: false, error });
    Object.assign(db, { transaction, run: write });
    expect([files(), clock.pendingTimers(), existsSync(work())]).toEqual([[], timers, false]);
    setUp();
  }
});

/** Lets a run that does not end reach its deadline and the few seconds after it. */
const giveUp = () => clock.advance(BACKUP_DEADLINE_MS + BACKUP_GIVE_UP_MS);

test("a run whose program never ends counts as failed, and its late end does no harm to the next one", async () => {
  const ends: ((status: number) => void)[] = [];
  const started: string[] = [];
  age = (file) => (started.push(file), new Promise((resolve) => ends.push(resolve)));
  backups.start();
  clock.advance(HOUR);
  await until(() => ends.length === 1);
  giveUp();
  await until(() => rows().length === 1);
  expect(rows()).toEqual([{ ok: 0, file: null, error: "encrypt_failed" }]);
  expect(backups.state()).toMatchObject({ state: "failing", error: "encrypt_failed" });

  // The next one is in the middle of its work when the old program ends as if nothing had happened.
  clock.advance(HOUR - BACKUP_DEADLINE_MS);
  await until(() => ends.length === 2);
  writeFileSync(started[1]!, encrypted(runs[1]!.plain));
  writeFileSync(started[0]!, encrypted(runs[0]!.plain));
  ends[0]!(0);
  await until(() => !existsSync(started[0]!));
  expect(existsSync(started[1]!)).toBe(true);
  age = () => undefined;
  ends[1]!(0);
  await until(() => rows().length === 2);
  const name = rows()[1]!.file!;
  expect(rows()[1]).toMatchObject({ ok: 1, error: null });
  expect(files()).toEqual([name, KEYS_BACKUP_FILE]);
  expect(decrypt(name).length).toBeGreaterThan(0);
  // No two runs ever write under one name, that of the key file included.
  const outputs = runs.map((r) => r.args.at(-1));
  expect(new Set(outputs).size).toBe(outputs.length);
});

test("a key file that an earlier program still holds is not written to", async () => {
  // Stands for a file that Windows does not delete.
  mkdirSync(join(dest, `${KEYS_BACKUP_FILE}.partial`));
  expect(await backups.request({ kind: "setup" })).toEqual({ ok: false, error: "destination_unavailable" });
  expect(runs).toEqual([]);
});

test("a destination that never answers fails the run, and a rotation that never ends does not", async () => {
  const real = fs.readdir;
  const hang = (from: number) => {
    let calls = 0;
    return spyOn(fs, "readdir").mockImplementation(((dir: string) => (++calls >= from ? new Promise(() => {}) : real(dir))) as unknown as typeof fs.readdir);
  };
  let spy = hang(1);
  try {
    const first = backups.request({ kind: "setup" });
    giveUp();
    expect(await first).toEqual({ ok: false, error: "destination_unavailable" });
    spy.mockRestore();
    // The first call deletes what earlier runs left, and the second one is the rotation's.
    spy = hang(2);
    backups.start();
    clock.advance(HOUR);
    await until(() => existsSync(join(dest, nameOf("2026-12-12", "0334"))));
    await until(() => spy.mock.calls.length === 2);
    giveUp();
    await until(() => rows().length === 2);
  } finally {
    spy.mockRestore();
  }
  expect(rows()[1]).toEqual({ ok: 1, file: nameOf("2026-12-12", "0334"), error: null });
});

test("after three runs that never ended, no other one starts until one of them ends", async () => {
  const ends: ((status: number) => void)[] = [];
  age = () => new Promise((resolve) => ends.push(resolve));
  for (let i = 1; i <= 3; i++) {
    const run = backups.request({ kind: "setup" });
    await until(() => ends.length === i);
    giveUp();
    expect(await run).toEqual({ ok: false, error: "encrypt_failed" });
  }
  await expect(backups.request({ kind: "setup" })).rejects.toMatchObject({ details: { reason: "backup_running" } });
  age = () => undefined;
  ends[0]!(1);
  let next = null;
  while (!next) {
    await Bun.sleep(1);
    next = await backups.request({ kind: "setup" }).catch(() => null);
  }
  expect(next).toMatchObject({ ok: true });
});

test("a backup that is overdue is not called so while it runs", async () => {
  clock.advance(40 * HOUR);
  expect(backups.state()).toMatchObject({ error: "overdue" });
  backups.start();
  expect(backups.state()).toEqual({ state: "pending" });
  await idle();
  expect(backups.state()).toMatchObject({ state: "ok" });
});

test("the state is pending, then overdue after 36 hours without a run, and a failure is told from its first run", async () => {
  expect(backups.state()).toEqual({ state: "pending" });
  const iso = (ms: number) => new Date(ms).toISOString();
  clock.advance(36 * HOUR - 1);
  expect(backups.state()).toEqual({ state: "pending" });
  clock.advance(1);
  expect(backups.state()).toEqual({ state: "failing", since: iso(clock.now()), error: "overdue", last_ok_at: null });

  await backups.request({ kind: "setup" });
  const lastOk = iso(clock.now());
  expect(backups.state()).toMatchObject({ state: "ok", at: lastOk });
  clock.advance(HOUR);
  const since = iso(clock.now());
  age = () => 1;
  await backups.request({ kind: "setup" });
  // More failures than the runs that are kept, written directly because each real run takes a while on Windows.
  for (let i = 1; i < 105; i++) {
    clock.advance(HOUR);
    t.ctx.db.run("INSERT INTO backup_runs (started_at, finished_at, ok, error) VALUES (?, ?, 0, 'encrypt_failed')", clock.now(), clock.now());
  }
  rmSync(dest, { recursive: true });
  await backups.request({ kind: "setup" });
  expect(backups.state()).toEqual({ state: "failing", since, error: "destination_unavailable", last_ok_at: lastOk });
  expect(rows()).toHaveLength(102);
});

test("rotation keeps the newest copy of 14 days and of 8 ISO weeks before them, and other files", async () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, 20) - n * 86_400_000).toISOString().slice(0, 10);
  const name = (d: string, time = "0300") => nameOf(d, time);
  const all = Array.from({ length: 120 }, (_, n) => name(day(n)));
  const kept = all.filter((n) => !backupsToDelete(all, ID).includes(n));
  // The 14 days go back to Thursday 2027-01-07. The week of 2026-12-28 to 2027-01-03 is one week, 53 of 2026.
  expect(kept.slice(14)).toEqual(["2027-01-06", "2027-01-03", "2026-12-27", "2026-12-20", "2026-12-13", "2026-12-06", "2026-11-29", "2026-11-22"].map((d) => name(d)));
  expect(backupsToDelete([name("2027-01-20", "1200"), name("2027-01-20"), name("2027-01-19")], ID)).toEqual([name("2027-01-20")]);

  const others = [
    name("2026-02-30"), name("2026-01-01", "2460"), name("2026-01-01").slice(0, -4), "old.db.age",
    // Those of a machine with another key.
    nameOf("2026-01-01", "0300", "00000000"), nameOf("2026-01-01", "0400", "00000000"),
  ];
  expect(backupsToDelete([...all, ...others], ID).filter((n) => others.includes(n))).toEqual([]);

  for (const n of [...all.slice(40), ...others]) writeFileSync(join(dest, n), "");
  backups.start();
  await hours(1);
  // The run of 2026-12-12 at 3:30 AM and the older copies: 14 days, 8 weeks, the keys and the other files.
  expect(files()).toHaveLength(14 + 8 + 1 + others.length);
  expect(files()).toContain(backupName(NIGHT + HOUR, TZ, ID));
});

test("a backup made by hand deletes none, and the next night's run leaves the newest of the day before", async () => {
  backups.start();
  await hours(1);
  const night = nameOf("2026-12-12", "0330");
  await hours(11);
  await backups.request({ kind: "setup" });
  // After midnight, but before the next night's run.
  await hours(10);
  await backups.request({ kind: "setup" });
  const made = [night, nameOf("2026-12-12", "1430"), nameOf("2026-12-13", "0030")];
  expect(files()).toEqual([...made, KEYS_BACKUP_FILE]);
  await hours(3);
  expect(files()).toEqual([made[1]!, nameOf("2026-12-13", "0330"), KEYS_BACKUP_FILE]);
});

test("a backup of a database whose audit chain is broken is still written", async () => {
  for (let i = 0; i < 3; i++) appendAudit(t.ctx.db, clock, { actor: { kind: "system" }, action: "user.created" });
  t.ctx.db.run("DELETE FROM audit_log WHERE id = 2");
  backups.start();
  await hours(1);
  expect(backups.state()).toMatchObject({ state: "ok", file: nameOf("2026-12-12", "0330") });
  expect(files()).toHaveLength(2);
});

test("a rotation that fails does not fail the run, and a run never deletes its own file", async () => {
  // A folder cannot be unlinked.
  mkdirSync(join(dest, nameOf("2026-12-12", "0100")));
  writeFileSync(join(dest, nameOf("2026-12-12", "2300")), "");
  backups.start();
  await hours(1);
  expect(rows()).toEqual([{ ok: 1, file: nameOf("2026-12-12", "0330"), error: null }]);
  expect(files()).toContain(nameOf("2026-12-12", "0330"));
  expect(t.logLines.join("\n")).toContain("backup.rotation_failed");
});

test("POST /api/admin/backup/run answers the file, refuses a second run and a staff device, and is audited", async () => {
  const key = seedDevice(t.ctx, seedUser(t.ctx, { role: "admin" }).id, { withCode: true }).key;
  const staff = seedDevice(t.ctx, seedUser(t.ctx, { studentId: "0000001" }).id, { withCode: true }).key;
  const post = async (k = key) => {
    const res = await call(t.app, "POST", "/api/admin/backup/run", { key: k });
    return [res.status, await res.json()];
  };
  expect(await post(staff)).toMatchObject([403, { error: { code: "forbidden" } }]);
  let finish = () => {};
  age = () => new Promise((resolve) => (finish = () => resolve(undefined as never)));
  const first = post();
  await until(() => runs.length === 1);
  expect(await post()).toMatchObject([409, { error: { code: "invalid_state", details: { reason: "backup_running" } } }]);
  age = () => undefined;
  finish();
  const [status, body] = await first;
  expect([status, RunBackupResponse.parse(body)]).toEqual([200, { ok: true, file: backupName(NIGHT, TZ, ID) }]);
  const system = AdminSystemResponse.parse(await (await call(t.app, "GET", "/api/admin/system", { key })).json());
  expect(system.backup).toMatchObject({ state: "ok", file: backupName(NIGHT, TZ, ID) });
  const audited = () => t.ctx.db.all("SELECT actor_kind FROM audit_log WHERE action = 'backup.requested'");
  expect(audited()).toEqual([{ actor_kind: "user" }]);

  setUp(false);
  expect(await post()).toMatchObject([409, { error: { code: "invalid_state", details: { reason: "backup_not_set_up" } } }]);
  expect(audited()).toHaveLength(1);
});

test("a machine with another key leaves the key file and the backups of the one before", async () => {
  await backups.request({ kind: "setup" });
  const before = files();
  t.ctx.studentIdKey = new Uint8Array(32).fill(2);
  backups = installBackups(t.ctx, { run });
  await backups.request({ kind: "setup" });
  expect(files()).toHaveLength(4);
  expect(files()).toEqual(expect.arrayContaining(before));
  expect(Buffer.from(decrypt(KEYS_BACKUP_FILE)).toString()).toBe(Buffer.from(TEST_STUDENT_ID_KEY).toString("hex"));
});

test("the first check does not hold up the start", async () => {
  clock.advance(HOUR);
  let copied = false;
  onVacuum((real) => (real(), (copied = true)));
  backups.start();
  expect(copied).toBe(false);
  await idle();
  expect([copied, rows().length]).toEqual([true, 1]);
});
