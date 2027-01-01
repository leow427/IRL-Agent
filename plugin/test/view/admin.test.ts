import { afterEach, expect, test } from "bun:test";
import { accountNames, ADMIN_ONLY, ADMIN_SCREENS, type AdminScreenId, adminMenu, projectsView } from "../../src/view/admin";
import { widthOf } from "../../src/view/width";
import { pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const ALL = new Set<AdminScreenId>(ADMIN_SCREENS.map((s) => s.id));

test("/admin for a staff account explains and calls no admin route", async () => {
  expect(adminMenu("staff", ALL)).toEqual(["Only admins can open the admin screens.", "", "Escape: back"]);
  // A window with no account yet, signed out or still connecting, does not tell an admin they are not one.
  expect(adminMenu(null, ALL)).toEqual(["Sign in to IRL Agent to open the admin screens.", "", "Escape: back"]);
  // The server part refuses the admin operations for a staff account before anything reaches the service.
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const before = s.sent.length;
  for (const [op, input] of [
    ["admin_projects", {}],
    ["admin_create_project", { user_id: s.b.user.id, name: "Robot arm" }],
    ["admin_update_project", { user_id: s.b.user.id, id: 1, active: false }],
    ["admin_users", {}],
    ["admin_devices", {}],
    ["admin_remove_device", { user_id: s.b.user.id, id: s.b.device.id }],
    ["admin_audit", {}],
    ["admin_verify_audit", {}],
    ["admin_create_user", { user_id: s.b.user.id, display_name: "Person C", student_id: "0000001", role: "admin" }],
    ["admin_update_user", { user_id: s.b.user.id, id: s.b.user.id, role: "admin" }],
    ["admin_disable_user", { user_id: s.b.user.id, id: s.b.user.id }],
    ["admin_issue_code", { user_id: s.b.user.id, id: s.b.user.id }],
    ["admin_profile", { id: s.b.user.id }],
    ["admin_put_profile", { user_id: s.b.user.id, id: s.b.user.id, body: "Text.", base_digest: "0" }],
    ["admin_bookings", { from: "2026-12-14T06:00:00Z", to: "2026-12-15T06:00:00Z" }],
    ["admin_cancel_booking", { user_id: s.b.user.id, id: 1 }],
    ["admin_current_turn", {}],
    ["admin_end_turn", { user_id: s.b.user.id, turn_id: 1 }],
    ["admin_maintenance", {}],
    ["admin_set_maintenance_mode", { user_id: s.b.user.id, on: true }],
    ["admin_add_block", { user_id: s.b.user.id, start_at: "now", end_at: "2026-12-15T06:00:00Z" }],
    ["admin_remove_block", { user_id: s.b.user.id, id: 1 }],
    ["admin_settings", {}],
    ["admin_usage", { days: 30 }],
    ["admin_hardware", { window: "24h" }],
    ["admin_system", {}],
    ["admin_run_backup", { user_id: s.b.user.id }],
    ["admin_security_events", { limit: 10 }],
    ["admin_alerts", {}],
    ["admin_ack_alerts", { user_id: s.b.user.id, ids: [1] }],
    ["admin_viewers", {}],
    ["admin_create_viewer", { user_id: s.b.user.id, name: "Person C" }],
    ["admin_issue_viewer_link", { user_id: s.b.user.id, id: 1 }],
    ["admin_remove_viewer", { user_id: s.b.user.id, id: 1 }],
    ["admin_set_setting", { user_id: s.b.user.id, key: "client.min_version", value: null }],
  ] as const) {
    expect(await w.call(op, input)).toEqual({ ok: false, code: "forbidden", message: ADMIN_ONLY });
  }
  expect(s.sent.slice(before).filter((r) => r.path.startsWith("/api/admin/"))).toEqual([]);
});

test("the admin menu lists the registered screens in section 10.2's order with their numbers", () => {
  expect(adminMenu("admin", new Set<AdminScreenId>(["projects", "devices"]))).toEqual([
    "Admin screens",
    "",
    "> 2  Devices",
    "  4  Projects",
    "",
    "Up and Down: select · Enter, or a screen's key: open · Escape: back",
  ]);
  expect(adminMenu("admin", new Set<AdminScreenId>(["projects", "devices"]), 1)).toContain("> 4  Projects");
});

test("the tenth screen opens with 0, the eleventh with p, and System keeps 9", () => {
  expect(adminMenu("admin", ALL, 8).slice(2, 13)).toEqual([
    "  1  People",
    "  2  Devices",
    "  3  Bookings",
    "  4  Projects",
    "  5  Usage",
    "  6  Hardware",
    "  7  Settings",
    "  8  Audit log",
    "> 9  System",
    "  0  Viewers",
    "  p  Problem reports",
  ]);
});

test("PA-217: the Projects key line renames with n and refreshes with r", () => {
  expect(projectsView([], 0).slice(-2)).toEqual(["Up and Down: select · a: add · n: rename · x: archive or restore", "r: refresh · Escape: back"]);
});

test("the projects screen shows active and archived in words", () => {
  const list = [
    { id: 1, name: "Robot arm", active: true },
    { id: 2, name: "Old project", active: false },
  ];
  expect(projectsView(list, 1)).toEqual([
    "Projects",
    "",
    "  Robot arm · active",
    "> Old project · archived",
    "",
    "Up and Down: select · a: add · n: rename · x: archive or restore",
    "r: refresh · Escape: back",
  ]);
  expect(projectsView([], 0)).toContain("No projects yet.");
});

test("no admin line is wider than 80 columns with a 60-character project name", () => {
  const lines = [...adminMenu("admin", ALL), ...adminMenu("staff", ALL), ...projectsView([{ id: 1, name: "W".repeat(60), active: false }], 0)];
  for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(80);
  expect(projectsView([{ id: 1, name: "W".repeat(60), active: false }], 0)[2]).toEndWith(" · archived");
});

test("people who share a name, and accounts whose name was removed, carry the account id, which a cut keeps", () => {
  const people = [[2, "Person B"], [3, "Person C"], [12, "Person B"], [7, "Removed account"]] as const;
  expect([...accountNames(people)]).toEqual([[2, "Person B (account 2)"], [3, "Person C"], [12, "Person B (account 12)"], [7, "Removed account (account 7)"]]);
  // Names that read the same once cut are told apart too.
  const long = [...accountNames([[1, `${"W".repeat(60)}1`], [12, `${"W".repeat(60)}2`]], 56).values()];
  expect(long).toEqual([`${"W".repeat(43)}… (account 1)`, `${"W".repeat(42)}… (account 12)`]);
});
