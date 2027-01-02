import type { Run } from "@irl/shared";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { telemetryOf } from "../../../service/src/context";
import { installAlerts } from "../../../service/src/ops/alerts";
import { installBackups } from "../../../service/src/ops/backup";
import { recordRequest } from "../../../service/src/records/requests";
import { recordSecurityEvent } from "../../../service/src/records/security-events";
import { version } from "../../../service/package.json";
import { encrypted } from "../../../service/test/support/fake-age";
import { sseCompletion } from "../../../service/test/support/fake-engine";
import { call, seedDevice, seedUser, TEST_ENGINE_READING } from "../../../service/test/support/harness";
import { createSharingTestContext, seedBooking } from "../../../service/test/support/sharing-harness";
import { flush } from "../../../service/test/support/wait";
import { createIrlApi, type IrlApi } from "../../src/core/api";
import { parseSse } from "../../src/core/sse";

/**
 * Records what this version of the service answers to every call of the client, for the clients of later releases to read
 * in a test (PA-423): `bun plugin/test/support/record-replies.ts` writes `plugin/test/fixtures/replies/<version>.json`.
 * It is the real service in memory on a fake clock, with made-up people, so the same code always writes the same file.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
const CLIENT_VERSION = "0.3.0";

/** Each call's different replies by the name of the call, null for one without a body, and the refusals and the stream's events. */
const recorded: Record<string, unknown[]> = {};
function record(name: string, reply: unknown): void {
  const list = (recorded[name] ??= []);
  if (!list.some((r) => Bun.deepEquals(r, reply))) list.push(reply);
}

/** What differs from one run or machine to the next gets a fixed value: secrets, hashes, sizes and Bun's version. */
const HASH = "0".repeat(64);
const FIXED: Record<string, unknown> = {
  device_key: "irl_dev_made_up_key",
  code: "ABCD-EFGH",
  path: "/dashboard/open/made-up-token",
  hash: HASH,
  prev_hash: HASH,
  bun: "1.0.0",
  database_bytes: 1_000_000,
  disk: { free_bytes: 600_000_000_000, total_bytes: 1_000_000_000_000, used_pct: 40, warn: false },
};
const settle = (reply: unknown, errors = false): unknown =>
  JSON.parse(JSON.stringify(reply), (key, v) => (Object.hasOwn(FIXED, key) && v !== null && !(key === "code" && (errors || !/^[A-Z0-9-]+$/.test(v))) ? FIXED[key] : v));

const root = mkdtempSync(join(tmpdir(), "irl-replies-"));
const run: Run = async (_cmd, args, o) => {
  if (o?.stdin) writeFileSync(args.at(-1)!, encrypted(o.stdin as Uint8Array));
  return { status: 0, stdout: "", stderr: "" };
};
const backup = { destination_dir: join(root, "backups"), recipients: ["age1pq1qqqq", "age1pq1zzzz"], age_path: "/irl/age" };

function lab(settings: Record<string, unknown> = {}, config = {}) {
  const t = createSharingTestContext({ settings, config });
  const events = (sseCompletion("hi") as { events: string[] }).events.join("");
  t.ctx.engine = { chat: async () => new Response(events, { headers: { "content-type": "text/event-stream" } }) };
  /** The client of a key, whose every reply is recorded. A refusal is recorded and answers undefined. */
  const client = (key: string | null): IrlApi => {
    let name = "";
    const api = createIrlApi({
      baseUrl: new URL("http://127.0.0.1:8787"),
      clientVersion: CLIENT_VERSION,
      key: async () => key,
      clock: t.clock,
      fetch: async (req) => {
        const res = await t.app.fetch(req);
        if (name === "eventsResponse") return res;
        const body = await res.clone().text();
        record(res.ok ? name : "errors", body === "" ? null : settle(JSON.parse(body), !res.ok));
        return res;
      },
    });
    return new Proxy(api, {
      get: (_, method: keyof IrlApi) => (...args: unknown[]) => {
        name = method;
        return (api[method] as (...a: unknown[]) => Promise<unknown>)(...args).catch(() => undefined);
      },
    });
  };
  const person = (label: string) => {
    const p = t.user(label);
    return { ...p, api: client(p.key) };
  };
  const admin = () => {
    const user = seedUser(t.ctx, { displayName: "Admin A", studentId: "0000900", role: "admin" });
    const { key, device } = seedDevice(t.ctx, user.id, { withCode: true });
    return { user, key, device, api: client(key) };
  };
  /** Records the person's events from now on. */
  const listen = async (api: IrlApi) => {
    const res = await api.eventsResponse(new AbortController().signal);
    void (async () => {
      for await (const f of parseSse(res.body!, () => {})) if (f.data) record("events", settle(JSON.parse(f.data)));
    })().catch(() => {});
  };
  /** Moves on in small steps, so that every timer runs at its time. */
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 30_000) {
      t.clock.advance(Math.min(30_000, left));
      await flush();
    }
  };
  const chat = async (key: string) => {
    const res = await call(t.app, "POST", "/v1/chat/completions", { key, body: { model: "irl", stream: true, messages: [{ role: "user", content: "hello" }] } });
    const body = await res.text();
    if (!res.ok) record("errors", settle(JSON.parse(body), true));
    await flush();
  };
  const iso = (offset: number) => new Date(t.clock.now() + offset).toISOString();
  return { t, client, person, admin, listen, wait, chat, iso };
}

/** The status and the queue in every phase, with the stream's events on the way. */
async function machine(): Promise<void> {
  const l = lab({ "booking.lead_minutes": 0 });
  const [a, b] = [l.person("Person A"), l.person("Person B")];
  for (const p of [a, b]) await l.listen(p.api);
  const statuses = async () => {
    await flush();
    await a.api.status();
    await b.api.status();
  };
  await statuses();
  await l.chat(a.key);
  await l.chat(b.key);
  await statuses();
  await b.api.joinQueue();
  await a.api.joinQueue();
  await statuses();
  // A reply still running is cut after the handover's grace.
  const turn = l.t.engine.current()!;
  const finish = l.t.startReply(turn.id);
  await a.api.release();
  await statuses();
  finish();
  await statuses();
  await l.wait(MIN);
  await statuses();
  await b.api.here();
  await statuses();
  await b.api.leaveQueue();
  await b.api.release();
  await l.wait(MIN);
  // An offer of a free machine at once, and one that lapses.
  await a.api.joinQueue();
  await statuses();
  await l.wait(3 * MIN);

  // A booked turn, from its reservation over the still-there card to its end.
  const start = Math.ceil(l.t.clock.now() / (15 * MIN)) * 15 * MIN;
  const at = (ms: number) => new Date(start + ms).toISOString();
  await a.api.book({ start_at: at(15 * MIN), end_at: at(75 * MIN) });
  await b.api.book({ start_at: at(90 * MIN), end_at: at(150 * MIN) });
  await b.api.book({ start_at: at(24 * HOUR), end_at: at(25 * HOUR) });
  await b.api.cancelBooking(3);
  await b.api.calendar();
  await l.chat(b.key);
  await l.wait(start + 6 * MIN - l.t.clock.now());
  await l.chat(b.key);
  await statuses();
  await l.wait(start + 15 * MIN - l.t.clock.now());
  await statuses();
  await l.wait(MIN);
  await statuses();
  await a.api.here();
  await statuses();
  await a.api.extend(1, { end_at: at(90 * MIN) });
  await l.wait(26 * MIN);
  await statuses();
  await a.api.stillHere();
  await l.chat(a.key);
  l.t.probe.setUp(false);
  l.t.sharing.model.start();
  await l.wait(MIN);
  await statuses();
  l.t.cleanup();
}

/** The end of a booking with a person waiting (PA-432). */
async function bookingEnd(): Promise<void> {
  const l = lab();
  const [a, b] = [l.person("Person A"), l.person("Person B")];
  for (const p of [a, b]) await l.listen(p.api);
  seedBooking(l.t, a.user.id, l.t.clock.now(), l.t.clock.now() + 15 * MIN);
  await l.chat(a.key);
  await b.api.joinQueue();
  await l.wait(10 * MIN);
  await a.api.status();
  l.t.cleanup();
}

/** A maintenance block, maintenance mode, and what they do to a turn and to bookings. */
async function maintenance(): Promise<void> {
  const l = lab({ "booking.lead_minutes": 0 });
  const [a, b, admin] = [l.person("Person A"), l.person("Person B"), l.admin()];
  for (const p of [a, b]) await l.listen(p.api);
  const start = l.t.clock.now();
  seedBooking(l.t, b.user.id, start + 60 * MIN, start + 120 * MIN);
  seedBooking(l.t, b.user.id, start + 26 * HOUR, start + 27 * HOUR);
  await l.chat(a.key);
  await admin.api.adminCurrentTurn();
  await admin.api.adminAddBlock(l.iso(30 * MIN), l.iso(90 * MIN));
  await admin.api.adminMaintenance();
  await a.api.calendar();
  await l.wait(26 * MIN);
  await l.chat(a.key);
  await a.api.status();
  await l.wait(6 * MIN);
  await a.api.status();
  await l.chat(a.key);
  await admin.api.adminBookings(l.iso(-48 * HOUR), l.iso(48 * HOUR));
  await admin.api.adminRemoveBlock(1);
  await admin.api.adminCancelBooking(2);
  await admin.api.adminSetMaintenanceMode(true);
  await a.api.status();
  await admin.api.adminSetMaintenanceMode(false);
  await l.chat(b.key);
  const turn = l.t.ctx.db.get<{ id: number }>("SELECT id FROM turns ORDER BY id DESC LIMIT 1")!;
  await admin.api.adminCurrentTurn();
  await admin.api.adminEndTurn(turn.id);
  await l.wait(5 * MIN);
  await b.api.status();
  await admin.api.adminAudit({});
  l.t.cleanup();
}

/** The account, its records and every admin screen. */
async function records(): Promise<void> {
  mkdirSync(backup.destination_dir);
  const l = lab({ "booking.lead_minutes": 0, "client.recommended_version": "0.4.0" }, { backup, booking_site_url: "https://book.example.org" });
  const { t } = l;
  const [a, admin] = [l.person("Person A"), l.admin()];
  await l.listen(a.api);
  const backups = installBackups(t.ctx, { run });
  await admin.api.adminSystem();
  await admin.api.adminRunBackup();
  await admin.api.adminSystem();
  // A folder that is gone fails the next one.
  rmSync(backup.destination_dir, { recursive: true });
  await admin.api.adminRunBackup();
  await admin.api.adminSystem();
  await l.wait(MIN);

  await a.api.me();
  await a.api.models();
  await a.api.notice();
  await l.wait(MIN);
  await a.api.enroll({ student_id: "0000000", device_name: "Second laptop", platform: "linux" });
  await flush();
  await a.api.enroll({ student_id: "9999999", device_name: "Laptop", platform: "macos" });
  await a.api.deviceNotices();
  await a.api.ackDeviceNotices(l.iso(0));
  await a.api.setRequireCode(true);
  await a.api.issueCode();
  await a.api.browserCode();
  await a.api.browsers();
  await a.api.signOutBrowsers();
  await a.api.devices();
  await a.api.profile();
  await a.api.putProfile({ body: "I print in PLA.", base_digest: null } as never);
  const profile = (await a.api.profile())!;
  await a.api.putProfile({ body: "I print in PETG.", base_digest: profile.digest });
  const own = (await a.api.profile())!;
  await admin.api.adminProfile(a.user.id);
  await admin.api.adminPutProfile(a.user.id, "They print in PETG.", own.digest);
  await a.api.profile();

  await admin.api.adminCreateProject({ name: "Robot arm" });
  await admin.api.adminCreateProject({ name: "Old printer" });
  await admin.api.adminUpdateProject(2, { active: false });
  await admin.api.adminProjects();
  await a.api.projects();

  // One booking in every state, and requests with every outcome.
  const now = t.clock.now();
  for (const [i, state] of (["completed", "released", "no_show", "cancelled", "scheduled"] as const).entries()) seedBooking(t, a.user.id, now + (i - 4.5) * 2 * HOUR, now + (i - 4) * 2 * HOUR, state);
  t.ctx.db.run("UPDATE bookings SET project_id = 1, end_reason = 'quiet' WHERE state = 'released'");
  await l.chat(a.key);
  const base = { userId: a.user.id, turnId: 1, durationMs: 1000, busyMs: 800, ttftMs: 100, promptTokens: 10, completionTokens: 5, stream: true, errorCode: null, httpStatus: 200, clientVersion: CLIENT_VERSION, projectId: 1 };
  recordRequest(t.ctx, { ...base, startedAt: now, outcome: "ok" });
  recordRequest(t.ctx, { ...base, startedAt: now, outcome: "error", errorCode: "stalled", httpStatus: 503, ttftMs: null, promptTokens: null, completionTokens: null });
  await a.api.ownBookings();
  // An open report and one that is done.
  for (const text of ["The screen stayed empty.", "It worked again."]) await a.api.report({ text, details: "IRL Agent 0.9.0" });
  await admin.api.adminSetReport(2, true);
  await admin.api.adminReports();
  await a.api.usage();
  await admin.api.adminDeleteReport(2);
  await admin.api.adminBookings(l.iso(-48 * HOUR), l.iso(48 * HOUR));

  for (const kind of ["service", "model"] as const) {
    t.sharing.ledger.open(kind, now);
    if (kind === "service") t.sharing.ledger.close(kind, now + 1);
  }
  // The engine answers for a while, then its reads fail.
  for (const reading of [TEST_ENGINE_READING, TEST_ENGINE_READING, "fail"] as const) {
    t.engineStatus.set(reading);
    await telemetryOf(t.ctx).sampleOnce();
    await admin.api.adminHardware("1h");
    await l.wait(MIN);
  }
  await admin.api.adminSystem();
  const alerts = installAlerts(t.ctx, { run, readDisk: async () => ({ blocks: 1000, bavail: 40 }), windows: false });
  alerts.start();
  await l.wait(2 * MIN);
  await admin.api.status();
  await admin.api.adminAlerts();
  await admin.api.adminAckAlerts([1]);
  await admin.api.adminAlerts();
  t.sharing.ledger.close("model", t.clock.now());
  alerts.stop();
  for (const window of ["1h", "24h", "7d", "30d", "365d"] as const) await admin.api.adminHardware(window);
  await admin.api.adminUsage(30);
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_bad_code", a.user.id);
  await admin.api.adminSecurityEvents(20);
  await admin.api.adminSettings();
  await admin.api.adminSetSetting("booking.step_minutes", 30);
  await admin.api.adminSetSetting("booking.step_minutes", 7);
  await admin.api.adminSetSetting("no.such.setting", 7);

  await admin.api.adminCreateUser({ display_name: "Person C", student_id: "0000777", role: "staff" });
  const c = t.ctx.db.get<{ id: number }>("SELECT id FROM users WHERE display_name = 'Person C'")!.id;
  await admin.api.adminUpdateUser(c, { role: "admin" });
  await admin.api.adminUpdateUser(c, { student_id: "0000779" });
  await admin.api.adminIssueCode(c);
  await admin.api.adminDisableUser(c);
  await admin.api.adminCreateUser({ display_name: "Person D", student_id: "0000778", role: "staff" });
  await admin.api.adminDisableUser(c + 1);
  await admin.api.adminUsers();
  await admin.api.adminDevices();
  await admin.api.adminCreateViewer({ name: "Viewer A" });
  await admin.api.adminIssueViewerLink(1);
  await admin.api.adminViewers();
  await admin.api.adminRemoveViewer(1);
  await admin.api.adminAudit({});
  await admin.api.adminVerifyAudit();
  await a.api.adminUsers();
  await a.api.cancelBooking(999);
  // A nightly backup that has not run for 36 hours.
  t.ctx.db.run("DELETE FROM backup_runs");
  t.ctx.db.run("INSERT INTO backup_runs (started_at, finished_at, ok, file, bytes) VALUES (?, ?, 1, 'irl-backup.db.age', 1)", now - 48 * HOUR, now - 48 * HOUR);
  t.clock.jump(48 * HOUR);
  // Set without the config's check, which refuses this section in a release older than it.
  Object.assign(t.ctx.config, { watchdog: {}, admin_dir: root });
  await admin.api.adminSystem();
  backups.stop();
  await admin.api.adminRemoveDevice(a.device.id);
  await a.api.me();
  await admin.api.removeDevice(admin.device.id);
  t.cleanup();
}

try {
  await machine();
  await bookingEnd();
  await maintenance();
  await records();
} finally {
  rmSync(root, { recursive: true, force: true });
}
const folder = join(import.meta.dir, "../fixtures/replies");
const file = join(folder, `${process.argv[2] ?? version}.json`);
mkdirSync(folder, { recursive: true });
// One reply a line.
const kinds = Object.entries(recorded).map(([name, list]) => `${JSON.stringify(name)}: [\n${list.map((r) => JSON.stringify(r)).join(",\n")}\n]`);
writeFileSync(file, `{\n${kinds.join(",\n")}\n}\n`);
console.log(`Recorded ${Object.values(recorded).flat().length} replies of ${Object.keys(recorded).length} kinds in ${file}`);
process.exit(0);
