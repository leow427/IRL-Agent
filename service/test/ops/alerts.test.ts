import { afterEach, beforeEach, expect, test } from "bun:test";
import { AlertListResponse, StatusResponse, type Run } from "@irl/shared";
import { installAlerts, listAlerts, type Alerts } from "../../src/ops/alerts";
import type { Backups } from "../../src/ops/backup";
import { appendAudit, pruneAudit } from "../../src/records/audit";
import { createReport, deleteReport, setReportDone } from "../../src/records/reports";
import { runRetention } from "../../src/records/retention";
import { recordSecurityEvent } from "../../src/records/security-events";
import { sharingOf } from "../../src/context";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";
import { flush } from "../support/wait";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let t: ReturnType<typeof createTestContext>;
let alerts: Alerts;
/** The percentage in use, or what reading it does instead. */
let disk: number | (() => Promise<never>);
let events: string[][];
let run: Run;
let backup: ReturnType<Backups["state"]>;
let outside: string[];
/** The reports that were sent outside, and whether the address takes them. */
let forwarded: Array<{ id: number; text: string; details: string }>;
let takes: () => Promise<boolean>;

const readDisk = async () => (typeof disk === "number" ? { blocks: 1000, bavail: 1000 - disk * 10 } : disk());
const install = (windows = true) => {
  alerts = installAlerts(t.ctx, { run: (...a) => run(...a), readDisk, windows, outside: { alert: (text) => void outside.push(text), report: (r) => (forwarded.push(r), takes()) } });
  alerts.start();
  return flush();
};
const minute = async (n = 1) => {
  for (let i = 0; i < n; i++) {
    // The probes run every 5 seconds, each waiting for the one before.
    for (let s = 0; s < 60; s += 5) {
      t.clock.advance(5_000);
      await flush();
    }
  }
};
const rows = () => t.ctx.db.all<{ kind: string; open: number }>("SELECT kind, cleared_at IS NULL AS open FROM alerts ORDER BY id").map((r) => `${r.kind} ${r.open ? "open" : "cleared"}`);
/** The Event Log entries so far, as "ID TYPE text". */
const written = () => events.map((a) => `${a[a.indexOf("/ID") + 1]} ${a[a.indexOf("/T") + 1]} ${a[a.indexOf("/D") + 1]}`);
const logged = (event: string) => t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event === event);

beforeEach(() => {
  t = createTestContext({}, { background: true });
  disk = 50;
  events = [];
  outside = [];
  forwarded = [];
  takes = async () => true;
  backup = { state: "pending" };
  t.ctx.backups = { state: () => backup } as Backups;
  run = async (cmd, args) => {
    expect(cmd).toEndWith("eventcreate.exe");
    events.push([...args]);
    return { status: 0, stdout: "", stderr: "" };
  };
});
afterEach(() => {
  alerts.stop();
  t.cleanup();
});

test("the model's alert starts after 10 minutes, and ends when the model is back", async () => {
  await install();
  t.probe.setUp(false);
  // The first failed probe, and so the outage, is at 9:00 AM and 5 seconds.
  await minute(10);
  expect(rows()).toEqual([]);
  await minute();
  expect(rows()).toEqual(["model_down open"]);
  expect(written()).toEqual(["100 WARNING The model has been down since 9:00 AM, outside maintenance."]);
  expect(logged("alert.raised")).toEqual([expect.objectContaining({ level: "warn", kind: "model_down", text: "The model has been down since 9:00 AM, outside maintenance." })]);
  await minute(30);
  expect(rows()).toHaveLength(1);
  t.probe.setUp(true);
  await minute();
  expect(rows()).toEqual(["model_down cleared"]);
  expect(written()[1]).toBe("101 INFORMATION Cleared: The model has been down since 9:00 AM, outside maintenance.");
  expect(logged("alert.cleared")).toEqual([expect.objectContaining({ level: "info", kind: "model_down" })]);
  t.probe.setUp(false);
  await minute(12);
  expect(rows()).toEqual(["model_down cleared", "model_down open"]);
});

test("maintenance clears the model's alert, and its end gives the model 10 minutes again", async () => {
  await install();
  const mode = (on: boolean) => sharingOf(t.ctx).scheduler.setMaintenanceMode(on, { kind: "system" });
  t.probe.setUp(false);
  await minute(11);
  mode(true);
  await minute();
  expect(rows()).toEqual(["model_down cleared"]);
  await minute(30);
  expect(rows()).toHaveLength(1);
  mode(false);
  await minute(9);
  expect(rows()).toHaveLength(1);
  await minute();
  expect(rows()).toEqual(["model_down cleared", "model_down open"]);
});

test("a restart keeps the model's alert open until a probe finds the model", async () => {
  t.ctx.db.run("INSERT INTO alerts (kind, raised_at, details) VALUES ('model_down', ?, ?)", t.clock.now(), JSON.stringify({ since: t.clock.now() }));
  t.probe.setUp(false);
  await install();
  await minute(3);
  expect(rows()).toEqual(["model_down open"]);
  t.probe.setUp(true);
  await minute();
  expect(rows()).toEqual(["model_down cleared"]);
});

test("the disk's alert starts at 80 percent and ends below 78", async () => {
  disk = 79;
  await install();
  expect(rows()).toEqual([]);
  for (const [used, after] of [[80, "open"], [79, "open"], [80, "open"], [78, "open"], [77, "cleared"], [79, "cleared"]] as const) {
    disk = used;
    await minute();
    expect([used, ...rows()]).toEqual([used, `disk_full ${after}`]);
  }
  disk = 80;
  await minute();
  expect(rows()).toEqual(["disk_full cleared", "disk_full open"]);
  expect(written()).toEqual(["120 WARNING The disk is 80 percent full.", "121 INFORMATION Cleared: The disk is 78 percent full.", "120 WARNING The disk is 80 percent full."]);
});

test("the backup's alert says why, starts again with another reason and ends with a success", async () => {
  await install();
  expect(rows()).toEqual([]);
  const since = new Date(t.clock.now()).toISOString();
  backup = { state: "failing", since, error: "encrypt_failed", last_ok_at: null };
  await minute(2);
  expect(rows()).toEqual(["backup open"]);
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = 1");
  backup = { state: "failing", since, error: "destination_unavailable", last_ok_at: null };
  await minute();
  expect(rows()).toEqual(["backup cleared", "backup open"]);
  expect(listAlerts(t.ctx)[0]).toMatchObject({ text: "Backups are failing: the backup folder could not be written.", acknowledged_at: null });
  backup = { state: "ok", at: since, file: "x" };
  await minute();
  // Overdue since 9:00 AM, so the last success was 36 hours before.
  backup = { state: "failing", since, error: "overdue", last_ok_at: null };
  await minute();
  expect(rows()).toEqual(["backup cleared", "backup cleared", "backup open"]);
  expect(written()).toEqual([
    "110 WARNING Backups are failing: the encryption tool failed.",
    "111 INFORMATION Cleared: Backups are failing: the encryption tool failed.",
    "110 WARNING Backups are failing: the backup folder could not be written.",
    "111 INFORMATION Cleared: Backups are failing: the backup folder could not be written.",
    "110 WARNING No backup has succeeded since 2026-11-29 9:00 PM.",
  ]);
});

test("a restart keeps the backup's alert open until a run succeeds or backups are turned off", async () => {
  const since = new Date(t.clock.now()).toISOString();
  for (const end of [{ state: "ok", at: since, file: "x" }, { state: "not_set_up" }] as const) {
    backup = { state: "failing", since, error: "overdue", last_ok_at: null };
    await install();
    alerts.stop();
    // The service counts its 36 hours again.
    backup = { state: "pending" };
    await install();
    await minute(2);
    expect(rows().at(-1)).toBe("backup open");
    backup = end;
    await minute();
    expect(rows().at(-1)).toBe("backup cleared");
    alerts.stop();
  }
  expect(events).toHaveLength(4);
});

test("a pause of every sign-in starts the sign-in alert again, and further pauses do not", async () => {
  const pause = async (scope: "id" | "service") => {
    recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", null, { scope });
    await minute();
    return rows();
  };
  await install();
  await pause("id");
  expect(await pause("id")).toEqual(["enroll_failures open"]);
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = 1");
  expect(await pause("service")).toEqual(["enroll_failures cleared", "enroll_failures open"]);
  expect(listAlerts(t.ctx)[0]!.acknowledged_at).toBeNull();
  await pause("id");
  expect(await pause("service")).toHaveLength(2);
  expect(written().map((w) => w.slice(0, 3))).toEqual(["130", "131", "130"]);
});

test("the sign-in alert lasts 24 hours from the newest pause and shows its time", async () => {
  const user = seedUser(t.ctx, { displayName: "Person A" });
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_bad_code", user.id);
  await install();
  expect(rows()).toEqual([]);
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", user.id);
  await minute();
  expect(written()).toEqual(["130 WARNING Sign-ins were paused after repeated failures, most recently at 9:00 AM."]);
  // Jumps, so that the timers of a whole day do not fire one by one.
  t.clock.jump(HOUR);
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", user.id);
  await minute();
  expect(listAlerts(t.ctx)[0]!.text).toBe("Sign-ins were paused after repeated failures, most recently at 10:01 AM.");
  t.clock.jump(DAY - 2 * MIN);
  // The overdue check runs now, a minute before the 24 hours end, and the next one at their end.
  t.clock.advance(0);
  await flush();
  expect(rows()).toEqual(["enroll_failures open"]);
  await minute();
  expect(rows()).toEqual(["enroll_failures cleared"]);
  expect(JSON.stringify([events, t.logLines.filter((l) => l.includes("alert.")), t.ctx.db.all("SELECT details FROM alerts")])).not.toMatch(/Person A|0000000/);
});

/** `n` sign-in attempts whose student ID matched no account. */
const guess = (n: number) => {
  for (let i = 0; i < n; i++) recordSecurityEvent(t.ctx.db, t.clock, "enroll_no_match", null);
};
/** Lets the minute's checks run after a jump of the clock. */
const later = async (ms: number) => {
  t.clock.jump(ms);
  t.clock.advance(0);
  await flush();
  await minute();
};

test("PA-436: 20 unmatched attempts within 24 hours raise the sign-in alert once, and other failures do not count", async () => {
  const user = seedUser(t.ctx, { displayName: "Person A" });
  for (let i = 0; i < 30; i++) recordSecurityEvent(t.ctx.db, t.clock, i % 2 ? "enroll_bad_code" : "enroll_code_missing", user.id);
  guess(1);
  await install();
  await later(DAY - 2 * MIN);
  // 20 in all, but the first is more than 24 hours old when the last arrive.
  guess(18);
  await minute(2);
  guess(1);
  await minute();
  expect(rows()).toEqual([]);
  guess(1);
  await minute();
  expect(written()).toEqual([`130 WARNING 20 sign-in attempts within 24 hours used a student ID that no account has, most recently at 9:02 AM.`]);
  guess(3);
  await minute(3);
  expect(rows()).toEqual(["enroll_failures open"]);
  expect(listAlerts(t.ctx)[0]!.text).toStartWith("23 sign-in attempts within 24 hours");
});

test("attempts on the booking page with a student ID that no account has count toward the same alert", async () => {
  await install();
  guess(10);
  for (let i = 0; i < 10; i++) recordSecurityEvent(t.ctx.db, t.clock, "browser_no_match", null);
  await minute();
  expect(rows()).toEqual(["enroll_failures open"]);
  expect(listAlerts(t.ctx)[0]!.text).toStartWith("20 sign-in attempts within 24 hours");
});

test("PA-436: marked read, the alert stays quiet for the same attempts and comes back for 20 more", async () => {
  guess(25);
  await install();
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = ?", t.clock.now());
  await minute();
  guess(19);
  await minute(3);
  expect(rows()).toEqual(["enroll_failures open"]);
  guess(1);
  await minute(3);
  expect(rows()).toEqual(["enroll_failures cleared", "enroll_failures open"]);
  expect(listAlerts(t.ctx)[0]!.acknowledged_at).toBeNull();
});

test("PA-436: reaching 20 unmatched attempts raises an alert that was read for a pause again", async () => {
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", null, { scope: "id" });
  guess(15);
  await install();
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = ?", t.clock.now());
  await minute();
  expect(rows()).toEqual(["enroll_failures open"]);
  guess(5);
  await minute(2);
  expect(rows()).toEqual(["enroll_failures cleared", "enroll_failures open"]);
  expect(listAlerts(t.ctx)[0]!.acknowledged_at).toBeNull();
});

test("PA-436: pauses that go on for a day after the alert was read raise it again, once", async () => {
  const pause = () => recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", null, { scope: "id" });
  pause();
  await install();
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = ?", t.clock.now());
  await later(DAY - 5 * MIN);
  pause();
  await minute(2);
  expect(rows()).toEqual(["enroll_failures open"]);
  await minute(5);
  expect(rows()).toEqual(["enroll_failures cleared", "enroll_failures open"]);
});

test("PA-436: the alert names both causes when both hold, and a pause of every sign-in starts it again", async () => {
  await install();
  guess(20);
  await minute();
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", null, { scope: "service" });
  await minute(2);
  expect(rows()).toEqual(["enroll_failures cleared", "enroll_failures open"]);
  expect(listAlerts(t.ctx)[0]!.text).toMatch(/^Sign-ins were paused after repeated failures, most recently at 9:01 AM\. 20 sign-in attempts within 24 hours used a student ID that no account has, most recently at 9:00 AM\.$/);
});

test("PA-436: the alert ends 24 hours after the last attempt that made 20, and a rate near 20 a day does not repeat it", async () => {
  guess(1);
  await install();
  for (let i = 0; i < 60; i++) {
    await later(DAY / 20);
    guess(1);
  }
  await minute();
  expect(rows()).toEqual(["enroll_failures open"]);
  await later(DAY - 5 * MIN);
  expect(rows()).toEqual(["enroll_failures open"]);
  await later(5 * MIN);
  expect(rows()).toEqual(["enroll_failures cleared"]);
});

test("PA-436: attempts through the service raise the alert, and no student ID is in it, the log or the database", async () => {
  seedUser(t.ctx, { studentId: "7777700" });
  await install();
  const enroll = (student_id: string) => call(t.app, "POST", "/api/device/enroll", { body: { student_id, device_name: "Laptop", platform: "macos", code: "ABCD-EFGH" } });
  for (let i = 10; i < 30; i++) expect((await enroll(`77777${i}`)).status).toBeGreaterThanOrEqual(400);
  expect((await enroll("7777700")).status).toBeGreaterThanOrEqual(400);
  await minute();
  expect(rows()).toEqual(["enroll_failures open"]);
  const kept = JSON.stringify([events, t.logLines, listAlerts(t.ctx), ...["alerts", "audit_log", "security_events"].map((table) => t.ctx.db.all(`SELECT * FROM ${table}`))]);
  expect(kept).not.toMatch(/77777\d\d/);
});

test("a channel that fails or hangs is logged once until it works, and stops neither the others nor the checks", async () => {
  await install();
  const ok = run;
  const flip = async (used: number) => {
    disk = used;
    await minute();
  };
  run = async () => ({ status: 5, stdout: "", stderr: "Access is denied." });
  await flip(90);
  await flip(10);
  const failed = () => logged("alert.channel_failed").map((l) => l.channel);
  expect(failed()).toEqual(["event_log"]);
  expect(t.logLines.map((l) => JSON.parse(l)).filter((l) => /^alert\.(raised|cleared)$/.test(l.event)).map((l) => l.text)).toEqual(["The disk is 90 percent full.", "Cleared: The disk is 90 percent full."]);
  run = ok;
  await flip(90);
  expect(events).toHaveLength(1);
  run = () => new Promise(() => {});
  await flip(10);
  await flip(90);
  expect(failed()).toEqual(["event_log", "event_log"]);
  run = ok;
  await minute();
  expect(written().at(-1)).toBe("120 WARNING The disk is 90 percent full.");
});

test("a check that fails or hangs is logged once, changes nothing and leaves the others running", async () => {
  disk = 90;
  await install();
  disk = () => Promise.reject(new Error("C:\\secret"));
  t.ctx.backups = { state: () => { throw new Error("C:\\secret"); } } as unknown as Backups;
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", null);
  await minute(3);
  expect(rows()).toEqual(["disk_full open", "enroll_failures open"]);
  expect(logged("alert.check_failed").map((l) => l.kind).sort()).toEqual(["backup", "disk_full"]);
  expect(t.logLines.join()).not.toContain("secret");
  disk = 10;
  t.ctx.backups = undefined;
  await minute();
  expect(rows()).toEqual(["disk_full cleared", "enroll_failures open"]);
  let reads = 0;
  disk = () => (reads++, new Promise(() => {}));
  await minute(3);
  expect(reads).toBe(1);
});

test("PA-516: an open report raises an alert, a new one raises it again also after it was marked read, and its end is not sent outside", async () => {
  const { id } = seedUser(t.ctx, { displayName: "Person A" });
  await install();
  const report = () => createReport(t.ctx, id, { text: "MARKER", details: "MARKER" });
  const first = report();
  await minute();
  expect(rows()).toEqual(["report open"]);
  await minute(5);
  expect(written()).toEqual(["150 WARNING 1 problem report is open. Type /admin and press p to read it."]);
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = 1");
  const second = report();
  await minute();
  expect(rows()).toEqual(["report cleared", "report open"]);
  expect(listAlerts(t.ctx)[0]).toMatchObject({ text: "2 problem reports are open. Type /admin and press p to read them.", acknowledged_at: null });
  // One fewer is no news.
  setReportDone(t.ctx, second, true, { kind: "system" });
  await minute();
  expect(listAlerts(t.ctx)[0]!.text).toBe("1 problem report is open. Type /admin and press p to read it.");
  deleteReport(t.ctx, first, { kind: "system" });
  await minute();
  expect(rows()).toEqual(["report cleared", "report cleared"]);
  // The reports themselves go there (PA-519).
  expect(outside).toEqual(["IRL Agent has started on the workstation."]);
  expect(JSON.stringify([events, t.logLines, outside])).not.toMatch(/MARKER|Person A/);
});

test("PA-519: each open report goes outside once, whole and without the name, also after a restart", async () => {
  const { id } = seedUser(t.ctx, { displayName: "Person A" });
  const report = (text: string) => createReport(t.ctx, id, { text, details: "Linux" });
  const [one, two] = [report("one"), report("two")];
  setReportDone(t.ctx, report("done before the address was set"), true, { kind: "system" });
  await install();
  await minute(2);
  expect(forwarded).toEqual([{ id: one, text: "one", details: "Linux" }, { id: two, text: "two", details: "Linux" }]);
  alerts.stop();
  await install();
  const three = report("three");
  await minute(2);
  expect(forwarded.slice(2)).toEqual([{ id: three, text: "three", details: "Linux" }]);
});

test("PA-519: a report that does not arrive is tried again every 5 minutes until it does, and one that was deleted meanwhile stays here", async () => {
  const { id } = seedUser(t.ctx);
  takes = async () => false;
  const first = createReport(t.ctx, id, { text: "first", details: "" });
  createReport(t.ctx, id, { text: "second", details: "" });
  await install();
  await minute(11);
  expect(forwarded.map((r) => r.text)).toEqual(["first", "second", "first", "second", "first", "second"]);
  deleteReport(t.ctx, first, { kind: "system" });
  takes = async () => true;
  await minute(5);
  expect(forwarded.slice(6).map((r) => r.text)).toEqual(["second"]);
});

test("PA-519: a report that the address refuses does not hold back the others", async () => {
  const { id } = seedUser(t.ctx);
  const refused = createReport(t.ctx, id, { text: "refused", details: "" });
  createReport(t.ctx, id, { text: "taken", details: "" });
  takes = async () => forwarded.at(-1)!.id !== refused;
  await install();
  await minute(6);
  expect(forwarded.map((r) => r.text)).toEqual(["refused", "taken", "refused"]);
});

test("PA-519: a report whose sending cannot be recorded is not sent again and again, and a slow one is sent once", async () => {
  const { id } = seedUser(t.ctx);
  let arrive = (_: boolean) => {};
  takes = () => new Promise((resolve) => (arrive = resolve));
  createReport(t.ctx, id, { text: "one", details: "" });
  await install();
  await minute(3);
  expect(forwarded.length).toBe(1);
  t.ctx.db.exec("CREATE TRIGGER full BEFORE UPDATE ON reports BEGIN SELECT RAISE(ABORT, 'full'); END");
  arrive(true);
  await minute(6);
  expect(forwarded.length).toBe(1);
  expect(logged("alert.check_failed")).toMatchObject([{ kind: "report" }]);
});

test("PA-517: a service that starts again and again says so at the fifth start within a day, and then sends nothing until the day is over", async () => {
  const restart = async () => {
    alerts.stop();
    sharingOf(t.ctx).ledger.record("service", t.clock.now() - 1_000, t.clock.now());
    await install();
  };
  await install();
  outside = [];
  for (let i = 0; i < 8; i++) await restart();
  const started = "IRL Agent has started on the workstation.";
  expect(outside).toEqual([started, started, started, started, `${started} This is the fifth start within 24 hours. The next ones send no message.`]);
  outside = [];
  t.clock.advance(DAY);
  await restart();
  expect(outside).toEqual([started]);
});

test("PA-517: the outside address gets each alert and its end, and after a restart the alerts that are still open", async () => {
  await install();
  disk = 90;
  await minute(2);
  alerts.stop();
  outside = [];
  await install();
  expect(outside).toEqual(["IRL Agent has started on the workstation. Still open: The disk is 90 percent full."]);
  disk = 10;
  await minute();
  expect(outside.slice(1)).toEqual(["Cleared: The disk is 90 percent full."]);
});

test("nothing is written or sent after a stop", async () => {
  await install();
  let answer = () => {};
  const reading = new Promise<void>((resolve) => (answer = resolve));
  disk = () => reading.then(() => ({ blocks: 100, bavail: 0 })) as Promise<never>;
  await minute();
  alerts.stop();
  answer();
  await flush();
  await minute(2);
  expect(rows()).toEqual([]);
});

test("a broken audit chain raises an alert at the start or after 3:00 AM, again for a further break, and not for the same one", async () => {
  const add = (n: number) => {
    for (let i = 0; i < n; i++) appendAudit(t.ctx.db, t.clock, { actor: { kind: "system" }, action: "user.created" });
  };
  /** Moves to a time of the lab's day, where the test starts at 9:00 AM, and lets the checks run. */
  const to = async (hours: number) => {
    t.clock.jump(hours * HOUR);
    await minute();
  };
  add(9);
  await install();
  expect(rows()).toEqual([]);
  t.ctx.db.run("DELETE FROM audit_log WHERE id = 5");
  await to(17); // 2:00 AM
  // At midnight a day began, but no night's check.
  const before = rows();
  await to(1.1);
  expect([before, rows()]).toEqual([[], ["audit_chain open"]]);
  expect(written()).toEqual(["140 WARNING The audit log was changed or damaged at entry 6."]);
  // The next night, and after a restart, it is the same problem.
  t.ctx.db.run("UPDATE alerts SET acknowledged_at = 1");
  await to(24);
  alerts.stop();
  await install();
  expect([rows(), written().length]).toEqual([["audit_chain open"], 1]);
  t.ctx.db.run("DELETE FROM audit_log WHERE id = 8");
  await to(24);
  expect(listAlerts(t.ctx).map((a) => [a.text, a.acknowledged_at])).toEqual([
    ["The audit log was changed or damaged at entry 6 and at 1 more.", null],
    ["The audit log was changed or damaged at entry 6.", new Date(1).toISOString()],
  ]);
  // The entries up to the second break grow old and are deleted, as retention does.
  t.ctx.db.run("DELETE FROM audit_log");
  await to(24);
  expect(rows()).toEqual(["audit_chain cleared", "audit_chain cleared"]);
  expect(written().at(-1)).toBe("141 INFORMATION Cleared: The audit log was changed or damaged at entry 6 and at 1 more.");
});

test("a break at an entry that was not named raises a new alert, whatever their number, and retention raises none", async () => {
  const add = (n: number) => {
    for (let i = 0; i < n; i++) appendAudit(t.ctx.db, t.clock, { actor: { kind: "system" }, action: "user.created" });
  };
  const remove = (...ids: number[]) => ids.forEach((id) => t.ctx.db.run("DELETE FROM audit_log WHERE id = ?", id));
  /** What the next night's check raises, after an admin has read the alert. */
  const next = async () => {
    t.ctx.db.run("UPDATE alerts SET acknowledged_at = 1");
    const before = written().length;
    t.clock.jump(24 * HOUR);
    await minute();
    return written().slice(before).filter((line) => line.startsWith("140"));
  };
  add(9);
  t.clock.jump(HOUR);
  const later = t.clock.now();
  add(3);
  remove(5);
  await install();
  expect(rows()).toEqual(["audit_chain open"]);
  // The same number of breaks, at another place.
  remove(6, 7);
  expect(await next()).toEqual(["140 WARNING The audit log was changed or damaged at entry 8."]);
  // Directly before the entry that is named: the check cannot tell it from the first deletion.
  remove(4);
  expect(await next()).toEqual([]);
  remove(10);
  expect(await next()).toHaveLength(1);

  // Retention alone: the break at 8 goes, and the one at 11 stays.
  add(3);
  pruneAudit(t.ctx.db, t.clock, later);
  expect(await next()).toEqual([]);
  expect(listAlerts(t.ctx)[0]!.text).toBe("The audit log was changed or damaged at entry 11.");
  // One went, and one came.
  pruneAudit(t.ctx.db, t.clock, later + 1);
  remove(14);
  expect(await next()).toEqual(["140 WARNING The audit log was changed or damaged at entry 15."]);
});

test("only Windows has an Event Log", async () => {
  disk = 90;
  await install(false);
  expect([rows(), events]).toEqual([["disk_full open"], []]);
});

test("an admin reads and acknowledges alerts, and the status counts the unread ones for admins only", async () => {
  const admin = seedUser(t.ctx, { role: "admin", displayName: "Person A" });
  const key = seedDevice(t.ctx, admin.id, { withCode: true }).key;
  const staff = seedUser(t.ctx, { studentId: "0000001" });
  const staffKey = seedDevice(t.ctx, staff.id, { withCode: true }).key;
  const status = async (k: string) => StatusResponse.parse(await (await call(t.app, "GET", "/api/client/status", { key: k })).json()).alerts;
  const list = async () => AlertListResponse.parse(await (await call(t.app, "GET", "/api/admin/alerts", { key })).json()).alerts;
  const ack = async (ids: unknown, k = key) => (await call(t.app, "POST", "/api/admin/alerts/ack", { key: k, body: { ids } })).status;
  const streamed: Array<number | null> = [];
  sharingOf(t.ctx).hub.open(admin.id, 1, (e) => void ("type" in e && e.type === "status" && streamed.push(e.status.alerts)), () => {});

  disk = 90;
  await install();
  await minute();
  disk = 10;
  await minute();
  disk = 85;
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", staff.id);
  await minute();
  expect([await status(key), await status(staffKey)]).toEqual([2, null]);
  const before = await list();
  expect(before.map((a) => [a.kind, a.cleared_at === null])).toEqual([["disk_full", true], ["enroll_failures", true], ["disk_full", false]]);
  const ids = before.map((a) => a.id);

  expect(await ack(ids, staffKey)).toBe(403);
  expect([await ack([]), await ack(Array.from({ length: 51 }, (_, i) => i + 1)), await ack(["1"])]).toEqual([400, 400, 400]);
  expect(await status(key)).toBe(2);
  expect([await ack([ids[0]!, ids[0]!, ids[2]!, 999]), await ack([ids[0]!])]).toEqual([200, 200]);
  expect(await status(key)).toBe(1);
  const after = await list();
  expect(after.map((a) => [a.acknowledged_by, a.acknowledged_at])).toEqual([["Person A", new Date(t.clock.now()).toISOString()], [null, null], [null, null]]);
  expect(t.ctx.db.all("SELECT actor_user_id, target_kind, target_id, details FROM audit_log WHERE action = 'alert.acknowledged'")).toEqual([
    { actor_user_id: admin.id, target_kind: "alert", target_id: String(ids[0]), details: '{"kind":"disk_full"}' },
  ]);
  expect(streamed.filter((n, i) => n !== streamed[i - 1])).toEqual([0, 1, 0, 1, 2, 1]);
});

test("cleared alerts are listed for 30 days and deleted after 90, and open ones stay", async () => {
  const now = t.clock.now();
  const add = (kind: string, clearedDaysAgo: number | null) =>
    t.ctx.db.run("INSERT INTO alerts (kind, raised_at, cleared_at, details) VALUES (?, ?, ?, ?)", kind, now - 200 * DAY, clearedDaysAgo === null ? null : now - clearedDaysAgo * DAY, '{"used_pct":90}');
  await install();
  alerts.stop();
  add("disk_full", 91);
  add("disk_full", 90);
  add("disk_full", 31);
  add("disk_full", 30);
  add("disk_full", null);
  expect(() => add("disk_full", null)).toThrow();
  expect(listAlerts(t.ctx)).toHaveLength(2);
  expect(runRetention(t.ctx).alerts).toBe(1);
  expect(rows()).toHaveLength(4);
  for (let i = 0; i < 60; i++) add("disk_full", 1);
  expect(listAlerts(t.ctx)).toHaveLength(50);
  expect(listAlerts(t.ctx)[0]!.cleared_at).toBeNull();
});
