import { afterAll, expect, test } from "bun:test";
import type {
  AdminBookingListResponse,
  AdminCurrentTurnResponse,
  AdminDeviceListResponse,
  AdminHardwareResponse,
  AdminSystemResponse,
  AdminUsageResponse,
  AdminUserListResponse,
  AdminViewersResponse,
  AlertListResponse,
  AuditListResponse,
  AuditVerifyResponse,
  MaintenanceResponse,
  ProfileResponse,
  ProjectListResponse,
  SecurityEventListResponse,
  SettingsResponse,
} from "@irl/shared";
import { createFakeEngineStatus, seedDevice, TEST_ENGINE_READING } from "../../../service/test/support/harness";
import type { IrlApi } from "../../src/core/api";
import { ADMIN_ONLY, ADMIN_SCREENS, accountNames, adminMenu, projectsView } from "../../src/view/admin";
import { adminBookingsView, blockConfirm, bookingWindow } from "../../src/view/admin-bookings";
import { devicesAdminView } from "../../src/view/admin-devices";
import { adminUsageView } from "../../src/view/admin-usage";
import { auditView } from "../../src/view/audit";
import { hardwareView } from "../../src/view/hardware";
import { peopleView, profileLines } from "../../src/view/people";
import { dialogTextWidth, screenTextWidth } from "../../src/view/profile";
import { settingsView } from "../../src/view/settings";
import { systemView } from "../../src/view/system";
import { type AdminListRow, rowTextWidth } from "../../src/view/table";
import { linkShown, viewersView } from "../../src/view/viewers";
import { widthOf } from "../../src/view/width";
import { filesIn, startLab, stateOf } from "../support/lab";
import { pluginService, pluginWindow } from "../support/plugin";
import { startTestService } from "../support/service";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Not 0000000, which the search of the database would find: the audit log's first entry has 64 zeros for an earlier hash. */
const STUDENT_A = "0000001";
const STUDENT_B = "0000002";
const STUDENT_C = "0000003";
/** The longest name the service takes: 80 characters. */
const LONG_NAME = "Person C ".repeat(8) + "of IRL 1";
const PROFILE = "Person B builds the greenhouse robot.";
/** Far above the time the tests take, for a slow Windows runner. */
const TIMEOUT_MS = 60_000;

const cleanups: Array<() => Promise<void> | void> = [];
afterAll(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Section 19, Phase 4: an admin's day, through the plugin's operations only, over real HTTP. Person A is the admin,
 * Person B is staff, and Person C becomes an admin with a name as long as names go. Returns what each step answered.
 */
async function runDay() {
  const lab = await startLab(cleanups, { studentId: STUDENT_A, readStatus: createFakeEngineStatus().read });
  const { pass, now } = lab;
  const start = now();
  const [a, b, c] = [await lab.laptop("a"), await lab.laptop("b"), await lab.laptop("c")];
  const ready = (l: typeof a) => stateOf(l, (s) => s.service === "ok" && s.status !== null);

  // People and devices. Nobody's clock moves before all three laptops are signed in.
  await a.call("sign_in", { student_id: STUDENT_A, code: lab.code });
  await ready(a);
  const user_id = (await a.state()).account!.userId;
  const { project } = await a.call("admin_create_project", { user_id, name: "Greenhouse" });
  const { user: userB } = await a.call("admin_create_user", { user_id, display_name: "Person B", student_id: STUDENT_B, role: "staff" });
  const { user: userC } = await a.call("admin_create_user", { user_id, display_name: LONG_NAME, student_id: STUDENT_C, role: "admin" });
  const { code: codeC } = await a.call("admin_issue_code", { user_id, id: userC.id });
  await c.call("sign_in", { student_id: STUDENT_C, code: codeC });
  await ready(c);
  await b.call("sign_in", { student_id: STUDENT_B });
  await ready(b);
  const enrolled = (await a.call("admin_devices")) as AdminDeviceListResponse;
  const first = enrolled.devices.find((d) => d.user_id === userB.id)!;
  const removedKey = b.key();
  const removed = await a.call("admin_remove_device", { user_id, id: first.id });
  // The service closes B's stream at its next heartbeat, and no clock moves here, so B learns of it from a refused request.
  await expect(b.call("own_bookings")).rejects.toThrow();
  const signedOut = await stateOf(b, (s) => s.account === null);
  await b.call("sign_in", { student_id: STUDENT_B });
  await ready(b);
  await b.call("set_project", { directory: b.directory, project_id: project.id });

  // Bookings: one the admin cancels, one a block cancels, and one nobody comes to.
  const book = async (from: number) => (await b.call("book", { user_id: userB.id, start_at: iso(start + from), end_at: iso(start + from + 30 * MIN), project_id: project.id })).booking;
  const cancelled = await book(25 * HOUR);
  await a.call("admin_cancel_booking", { user_id, id: cancelled.id });
  const blocked = await book(49 * HOUR);
  const block = await a.call("admin_add_block", { user_id, start_at: iso(start + 48 * HOUR), end_at: iso(start + 50 * HOUR) });
  const missed = await book(45 * MIN);
  const modes = [await a.call("admin_set_maintenance_mode", { user_id, on: true })];
  modes.push(await a.call("admin_set_maintenance_mode", { user_id, on: false }));

  // A turn that the admin ends while another person waits for the machine.
  await b.request("ses_b", "B's instruction");
  const waiting = c.request("ses_c", "C's instruction");
  await stateOf(c, (s) => s.status!.queue.your_position === 1);
  await pass(4 * MIN);
  const held = (await a.call("admin_current_turn")) as AdminCurrentTurnResponse;
  await a.call("admin_end_turn", { user_id, turn_id: held.turn!.id });
  // Before the clocks move: a step taken while the released request runs would count as time C used the machine.
  const answered = await waiting;
  await pass(2 * MIN);
  const next = (await a.call("admin_current_turn")) as AdminCurrentTurnResponse;
  const busy = await stateOf(a, (s) => s.status!.machine.holder?.display_name === LONG_NAME);

  await a.call("admin_set_setting", { user_id, key: "booking.daily_cap_minutes", value: 240 });
  const before = (await a.call("admin_profile", { id: userB.id })) as ProfileResponse;
  await a.call("admin_put_profile", { user_id, id: userB.id, body: PROFILE, base_digest: before.digest });

  // The hour of hardware readings completes, and the booking's time passes.
  await pass(start + HOUR + 5 * MIN - now());

  const settled = now();
  const window = bookingWindow(settled, "America/Chicago", 0);
  return {
    lab, a, b, c, user_id, project, userB, userC, codeC, removedKey, held, next,
    first, removed, signedOut, cancelled, blocked, block, missed, modes, answered, window,
    /** While the person with the long name holds the machine. */
    busy: busy.status!,
    status: (await a.state()).status!,
    users: (await a.call("admin_users")) as AdminUserListResponse,
    devices: (await a.call("admin_devices")) as AdminDeviceListResponse & { current_device_id: number | null },
    projects: (await a.call("admin_projects")) as ProjectListResponse,
    bookings: (await a.call("admin_bookings", { from: iso(window.from), to: iso(window.to) })) as AdminBookingListResponse,
    maintenance: (await a.call("admin_maintenance")) as MaintenanceResponse,
    profile: (await a.call("admin_profile", { id: userB.id })) as ProfileResponse,
    settings: (await a.call("admin_settings")) as SettingsResponse,
    usage: (await a.call("admin_usage", { days: 90 })) as AdminUsageResponse,
    hardware: (await a.call("admin_hardware", { window: "24h" })) as AdminHardwareResponse,
    system: (await a.call("admin_system")) as AdminSystemResponse,
    events: (await a.call("admin_security_events", { limit: 10 })) as SecurityEventListResponse,
    alerts: (await a.call("admin_alerts")) as AlertListResponse,
    audit: (await a.call("admin_audit", { order: "desc" })) as AuditListResponse & { labels: Record<string, string> },
    chain: (await a.call("admin_verify_audit")) as AuditVerifyResponse,
  };
}

/** One day serves every test that needs it, whichever runs first. */
let started: ReturnType<typeof runDay> | undefined;
const labDayRun = () => (started ??= runDay());

test("an admin runs the lab from the admin screens", async () => {
  const d = await labDayRun();
  const { a, b } = d;

  // The removed device stopped at once, and B's second enrollment is a new device with a new key.
  expect(d.removed).toEqual({ signed_out: false });
  expect(d.signedOut.service).toBe("signed_out");
  expect(b.key()).not.toBe(d.removedKey);
  const asDevice = (key: string) => fetch(`${d.lab.base}/api/client/me`, { headers: { authorization: `Bearer ${key}` } });
  expect((await asDevice(d.removedKey)).status).toBe(401);
  expect(d.devices.devices.filter((x) => x.user_id === d.userB.id).map((x) => x.id)).toEqual([d.first.id + 1]);
  expect(d.devices.current_device_id).toBe(d.devices.devices.find((x) => x.user_id === d.user_id)!.id);
  expect(d.users.users.map((u) => [u.display_name, u.role, u.device_count])).toEqual([["Person A", "admin", 1], ["Person B", "staff", 1], [LONG_NAME, "admin", 1]]);

  // The admin's cancellation, the block's and the booking nobody came to.
  expect(d.block.cancelled_booking_ids).toEqual([d.blocked.id]);
  expect(d.bookings.bookings.map((x) => [x.id, x.state, x.end_reason])).toEqual([
    [d.missed.id, "no_show", "no_show"],
    [d.cancelled.id, "cancelled", "admin"],
    [d.blocked.id, "cancelled", "maintenance"],
  ]);
  expect(d.modes.map((m) => m.mode)).toEqual([true, false]);
  expect(d.maintenance).toMatchObject({ mode: false, blocks: [{ id: d.block.block.id }] });

  // The ended turn passed the machine to the person who waited, whose request was then answered.
  expect(d.held.turn).toMatchObject({ holder_user_id: d.userB.id, kind: "walk_up" });
  expect(d.next.turn).toMatchObject({ holder_user_id: d.userC.id, holder_display_name: LONG_NAME });
  expect(d.answered).toMatchObject({ status: 200, text: expect.stringContaining("hello from the fake") });

  // The new cap holds for B's next booking, and B is asked about the new profile.
  expect(d.settings.settings["booking.daily_cap_minutes"]).toBe(240);
  expect(d.status.rules.daily_cap_minutes).toBe(240);
  const at = (h: number) => iso(Date.parse("2026-12-02T15:00:00Z") + h * HOUR);
  await expect(b.call("book", { user_id: d.userB.id, start_at: at(0), end_at: at(4.25) })).rejects.toThrow("You can book 4 hours a day");
  expect(d.profile).toMatchObject({ body: PROFILE, updated_by: "admin" });
  expect(await b.call("profile")).toMatchObject({ accepted: null, current: { body: PROFILE, updated_by: "admin" } });

  expect(d.usage.totals).toMatchObject({ turns: 2, held_ms: 14 * MIN, no_shows: 1, requests: 2 });
  expect(d.usage.queue.waits).toBe(1);
  expect(d.usage.people.map((p) => [p.display_name, p.held_ms])).toEqual([[LONG_NAME, 10 * MIN], ["Person B", 4 * MIN]]);
  expect(d.hardware.current).toMatchObject({ gpu_name: TEST_ENGINE_READING.gpuName, engine_version: TEST_ENGINE_READING.engineVersion, vram_total_mib: TEST_ENGINE_READING.vramTotalMib });
  expect(d.hardware.failing_since).toBeNull();
  // One point for every 20 minutes of the day so far.
  expect(d.hardware.series.gpu_util_pct.avg.filter((v) => v !== null)).toEqual([40, 40, 40, 40]);
  // The 7-day window answers too.
  const week = (await a.call("admin_hardware", { window: "7d" })) as AdminHardwareResponse;
  expect(week.series.gpu_power_w.max).toContain(TEST_ENGINE_READING.gpuPowerW!);
  expect(d.system).toMatchObject({ versions: { engine: TEST_ENGINE_READING.engineVersion }, health: { model_available: true, maintenance: false, engine_failing_since: null } });
  expect(d.events.events).toEqual([]);

  // The audit log, newest first. A block's entry counts the bookings it cancelled.
  expect(d.audit.entries.map((e) => [e.action, e.actor_user_id, e.target_id])).toEqual([
    ["profile.changed", d.user_id, String(d.userB.id)],
    ["setting.changed", d.user_id, "booking.daily_cap_minutes"],
    ["turn.ended", d.user_id, String(d.held.turn!.id)],
    ["maintenance.mode_changed", d.user_id, null],
    ["maintenance.mode_changed", d.user_id, null],
    ["maintenance.block_created", d.user_id, String(d.block.block.id)],
    ["booking.cancelled", d.user_id, String(d.cancelled.id)],
    ["device.enrolled", d.userB.id, String(d.first.id + 1)],
    ["device.removed", d.user_id, String(d.first.id)],
    ["device.enrolled", d.userB.id, String(d.first.id)],
    ["device.enrolled", d.userC.id, "2"],
    ["code.issued", d.user_id, String(d.userC.id)],
    ["user.created", d.user_id, String(d.userC.id)],
    ["user.created", d.user_id, String(d.userB.id)],
    ["project.created", d.user_id, String(d.project.id)],
    ["device.enrolled", d.user_id, "1"],
    ["setup.code_issued", null, String(d.user_id)],
    ["setup.admin_created", null, String(d.user_id)],
    ["user.created", null, String(d.user_id)],
  ]);
  expect(d.audit.entries.find((e) => e.action === "maintenance.block_created")!.details.cancelled_count).toBe(1);
  expect(d.chain).toEqual({ ok: true, checked: d.audit.entries.length });
}, TIMEOUT_MS);

test("a manager reads the dashboard from the link the admin made", async () => {
  const d = await labDayRun();
  const { a, b, c, user_id, lab } = d;
  const { viewer, link } = await a.call("admin_create_viewer", { user_id, name: "Manager A" });
  expect(link).toStartWith(`${lab.base}/dashboard/open/`);

  const get = (url: string, cookie = "") => fetch(url, { headers: { cookie }, redirect: "manual" });
  const press = () => fetch(link, { method: "POST", headers: { "sec-fetch-site": "same-origin" }, redirect: "manual" });
  const textOf = async (res: Response) => (await res.text()).replace(/<\/?strong>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  // A mail program or a preview may read the link first, and it still works.
  for (let i = 0; i < 2; i++) {
    const page = await get(link);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Open the dashboard");
  }
  const pressed = await press();
  expect([pressed.status, pressed.headers.get("location")]).toEqual([303, "/dashboard"]);
  const cookie = pressed.headers.get("set-cookie")!.split(";")[0]!;

  const page = await get(`${lab.base}/dashboard?period=90d`, cookie);
  expect(page.status).toBe(200);
  const text = await textOf(page);
  // The turns, each with its person, its times in the lab's zone and its project.
  expect(text).toContain(`9:00 AM - 9:04 AM Person B Greenhouse`);
  expect(text).toContain(`9:04 AM - 9:14 AM ${LONG_NAME} No project given`);
  // The totals of the Usage screen for the same 90 days: 14 minutes held, one wait of 4 minutes and one no-show.
  const { totals, queue, people } = (await a.call("admin_usage", { days: 90 })) as AdminUsageResponse;
  const hours = (ms: number) => (ms / HOUR).toFixed(1);
  expect(text).toContain(`${people.filter((p) => p.held_ms > 0).length} people used the machine for ${hours(totals.held_ms)} hours in the last 90 days`);
  for (const p of people) expect(text).toContain(`${p.display_name} ${hours(p.held_ms)}`);
  expect([queue.waits, Math.round(queue.longest_ms! / MIN)]).toEqual([1, 4]);
  expect(text).toContain("Someone waited in line once before they got the machine, for 4 minutes.");
  expect(totals.no_shows).toBe(1);
  expect(text).toContain("1 booking was missed");
  expect(text).toContain("Signed in as Manager A .");

  // The link works once, in no other browser.
  expect((await get(link)).status).toBe(404);
  expect((await press()).status).toBe(404);

  await a.call("admin_remove_viewer", { user_id, id: viewer.id });
  const after = await get(`${lab.base}/dashboard`, cookie);
  expect(after.status).toBe(401);
  expect(await after.text()).not.toContain("Person B");

  const log = (await a.call("admin_audit", { order: "desc", action: "viewer." })) as AuditListResponse;
  expect(log.entries.filter((e) => e.target_id === String(viewer.id)).map((e) => e.action)).toEqual(["viewer.removed", "viewer.link_used", "viewer.link_issued", "viewer.created"]);
  expect(await a.call("admin_verify_audit")).toMatchObject({ ok: true });

  // No link, cookie, student ID or one-time code is in the service's log, its database or a laptop's data folder.
  const secrets = [link.split("/").at(-1), cookie.split("=")[1], STUDENT_A, STUDENT_B, STUDENT_C, lab.code, d.codeC, d.codeC.replace("-", "")];
  for (const s of secrets) expect(s.length).toBeGreaterThan(6);
  const logs = lab.logs();
  expect(logs).toContain('"/dashboard/open/:token"');
  expect(logs).not.toContain('"level":"error"');
  const database = filesIn(lab.data);
  expect(database.map((f) => f.name)).toContain("irl.db");
  // What is stored as text is found, so the search below means something.
  expect(database.some((f) => f.text.includes(PROFILE))).toBe(true);
  const folders = [a, b, c].flatMap((l) => filesIn(l.dataDir));
  expect(folders.map((f) => f.name)).toContain("state.json");
  const events = [a, b, c].map((l) => ({ name: "events", text: JSON.stringify(l.host.rpcEvents()) }));
  for (const f of [{ name: "log", text: logs }, ...database, ...folders, ...events]) {
    // The place in the list and not the secret, so that a failure prints none.
    expect([f.name, secrets.findIndex((s) => f.text.includes(s))]).toEqual([f.name, -1]);
  }
}, TIMEOUT_MS);

type AdminMethod = Extract<keyof IrlApi, `admin${string}`>;
/** Every admin method of the API with valid arguments, and the input of the operation that calls it. */
const ADMIN_CALLS: { [M in AdminMethod]: { args: Parameters<IrlApi[M]>; input: Record<string, unknown> } } = {
  adminProjects: { args: [], input: {} },
  adminCreateProject: { args: [{ name: "Robot arm" }], input: { name: "Robot arm" } },
  adminUpdateProject: { args: [1, { active: false }], input: { id: 1, active: false } },
  adminUsers: { args: [], input: {} },
  adminCreateUser: {
    args: [{ display_name: "Person C", student_id: STUDENT_C, role: "admin" }],
    input: { display_name: "Person C", student_id: STUDENT_C, role: "admin" },
  },
  adminUpdateUser: { args: [1, { role: "admin" }], input: { id: 1, role: "admin" } },
  adminDisableUser: { args: [1], input: { id: 1 } },
  adminIssueCode: { args: [1], input: { id: 1 } },
  adminProfile: { args: [1], input: { id: 1 } },
  adminPutProfile: { args: [1, "Text.", "0"], input: { id: 1, body: "Text.", base_digest: "0" } },
  adminDevices: { args: [], input: {} },
  adminRemoveDevice: { args: [1], input: { id: 1 } },
  adminAudit: { args: [{}], input: {} },
  adminVerifyAudit: { args: [], input: {} },
  adminUsage: { args: [30], input: { days: 30 } },
  adminHardware: { args: ["24h"], input: { window: "24h" } },
  adminSystem: { args: [], input: {} },
  adminRunBackup: { args: [], input: {} },
  adminSecurityEvents: { args: [10], input: { limit: 10 } },
  adminAlerts: { args: [], input: {} },
  adminAckAlerts: { args: [[1]], input: { ids: [1] } },
  adminSettings: { args: [], input: {} },
  adminSetSetting: { args: ["client.min_version", null], input: { key: "client.min_version", value: null } },
  adminBookings: { args: ["2026-12-01T06:00:00Z", "2026-12-02T06:00:00Z"], input: { from: "2026-12-01T06:00:00Z", to: "2026-12-02T06:00:00Z" } },
  adminCancelBooking: { args: [1], input: { id: 1 } },
  adminCurrentTurn: { args: [], input: {} },
  adminEndTurn: { args: [1], input: { turn_id: 1 } },
  adminMaintenance: { args: [], input: {} },
  adminSetMaintenanceMode: { args: [true], input: { on: true } },
  adminAddBlock: { args: ["now", "2026-12-02T06:00:00Z"], input: { start_at: "now", end_at: "2026-12-02T06:00:00Z" } },
  adminRemoveBlock: { args: [1], input: { id: 1 } },
  adminViewers: { args: [], input: {} },
  adminCreateViewer: { args: [{ name: "Manager A" }], input: { name: "Manager A" } },
  adminIssueViewerLink: { args: [1], input: { id: 1 } },
  adminRemoveViewer: { args: [1], input: { id: 1 } },
  adminReports: { args: [], input: {} },
  adminSetReport: { args: [1, true], input: { id: 1, done: true } },
  adminDeleteReport: { args: [1], input: { id: 1 } },
};

test("the service refuses every admin route for a staff key, and a staff window sends none", async () => {
  const t = startTestService();
  cleanups.push(() => t.cleanup());
  // Enrolled with a code, as an admin's device is, so that only the role is missing (D-40).
  t.setKey(seedDevice(t.ctx, t.user("Person B").user.id, { withCode: true }).key);
  const before = t.ctx.db.all("SELECT id FROM audit_log");
  for (const [method, { args }] of Object.entries(ADMIN_CALLS)) {
    const answer = (t.api[method as AdminMethod] as (...a: unknown[]) => Promise<unknown>)(...args).then(
      () => "answered",
      (e: { code?: string }) => e.code,
    );
    expect([method, await answer]).toEqual([method, "forbidden"]);
  }
  expect(t.ctx.db.all("SELECT id FROM audit_log")).toEqual(before);

  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  for (const [method, { input }] of Object.entries(ADMIN_CALLS)) {
    const op = method.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`);
    expect([op, await w.call(op, { user_id: s.b.user.id, ...input })]).toEqual([op, { ok: false, code: "forbidden", message: ADMIN_ONLY }]);
  }
  expect(s.sent.filter((r) => r.path.startsWith("/api/admin"))).toEqual([]);
});

test("every admin screen's lines fit an 80-column screen with the answers of this run", async () => {
  const d = await labDayRun();
  const { a, user_id, status } = d;
  const tz = status.time_zone;
  const { link, expires_at } = await a.call("admin_create_viewer", { user_id, name: LONG_NAME });
  const viewers = (await a.call("admin_viewers")) as AdminViewersResponse;
  const names = accountNames(d.users.users.map((u) => [u.id, u.display_name]));

  const people = peopleView(d.users.users, d.devices.devices, { selfUserId: user_id, tz });
  const shownViewers = viewersView(viewers, { tz });
  const { from, to } = d.window;
  const screens: Record<string, { lines: string[]; rows?: AdminListRow<unknown>[] }> = {
    menu: { lines: adminMenu("admin", new Set(ADMIN_SCREENS.map((s) => s.id))) },
    people: { lines: [...people.header, ...d.users.users.flatMap((u) => people.detail(u.id))], rows: people.rows },
    profile: { lines: profileLines(LONG_NAME, d.profile, tz) },
    ...listed("devices", devicesAdminView(d.devices.devices, { currentDeviceId: d.devices.current_device_id, filterUserId: null, now: Date.parse(d.devices.now), tz })),
    ...listed("bookings", adminBookingsView({ bookings: d.bookings.bookings, maintenance: d.maintenance, status: d.busy, turn: d.next.turn, from, to, tz, now: Date.parse(d.next.now) })),
    projects: { lines: projectsView(d.projects.projects, 0) },
    usage: { lines: adminUsageView(d.usage) },
    hardware: { lines: hardwareView(d.hardware) },
    settings: { lines: d.settings.catalog.flatMap((s) => settingsView(d.settings.catalog, s.key).detail), rows: settingsView(d.settings.catalog, null).rows },
    ...listed(
      "audit",
      auditView({ entries: d.audit.entries, names, labels: new Map(Object.entries(d.audit.labels)), tz, chain: d.chain, group: "Viewers", person: LONG_NAME, more: true }),
    ),
    system: { lines: systemView(d.system, d.events.events, names, d.alerts.alerts) },
    viewers: { lines: [...shownViewers.header, ...viewers.viewers.flatMap((v) => shownViewers.detail(v.id))], rows: shownViewers.rows },
  };
  for (const [name, { lines, rows }] of Object.entries(screens)) {
    const wide = [...lines.filter((l) => widthOf(l) > screenTextWidth()), ...(rows ?? []).flatMap((r) => r.lines).filter((l) => widthOf(l) > rowTextWidth())];
    expect([name, wide]).toEqual([name, []]);
    // A screen with nothing on it would fit too.
    expect(lines.length + (rows ?? []).length).toBeGreaterThan(3);
  }

  const shown = linkShown(LONG_NAME, link, Date.parse(expires_at), tz);
  const block = blockConfirm("now", to, d.bookings.bookings, tz);
  for (const line of [...shown.before, ...shown.after, ...block]) expect(widthOf(line)).toBeLessThanOrEqual(dialogTextWidth());
}, TIMEOUT_MS);

const listed = (name: string, v: { header: string[]; rows: AdminListRow<unknown>[] }) => ({ [name]: { lines: v.header, rows: v.rows } });

test("the menu lists all eleven screens, 1 to 9, 0 and p", () => {
  expect(adminMenu("admin", new Set(ADMIN_SCREENS.map((s) => s.id))).slice(2, 13)).toEqual([
    "> 1  People",
    "  2  Devices",
    "  3  Bookings",
    "  4  Projects",
    "  5  Usage",
    "  6  Hardware",
    "  7  Settings",
    "  8  Audit log",
    "  9  System",
    "  0  Viewers",
    "  p  Problem reports",
  ]);
});
