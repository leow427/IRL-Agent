import { afterEach, expect, test } from "bun:test";
import { ADMIN_ONLY, adminMenu, projectsView } from "../../src/view/admin";
import { widthOf } from "../../src/view/width";
import { pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

test("/admin for a staff account explains and calls no admin route", async () => {
  expect(adminMenu("staff")).toEqual(["Only admins can open the admin screens.", "", "Escape: back"]);
  // A window with no account yet, signed out or still connecting, does not tell an admin they are not one.
  expect(adminMenu(null)).toEqual(["Sign in to IRL Agent to open the admin screens.", "", "Escape: back"]);
  // The server part refuses the admin operations for a staff account before anything reaches the service.
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const before = s.sent.length;
  for (const [op, input] of [
    ["admin_projects", {}],
    ["admin_create_project", { user_id: s.b.user.id, name: "Robot arm" }],
    ["admin_update_project", { user_id: s.b.user.id, id: 1, active: false }],
  ] as const) {
    expect(await w.call(op, input)).toEqual({ ok: false, code: "forbidden", message: ADMIN_ONLY });
  }
  expect(s.sent.slice(before).filter((r) => r.path.startsWith("/api/admin/"))).toEqual([]);
});

test("the admin menu lists only the screens that exist", () => {
  expect(adminMenu("admin")).toEqual([
    "Admin screens",
    "",
    "> Projects",
    "",
    "People, devices, bookings, usage, hardware, settings, the audit log and the",
    "system screen arrive in a later version.",
    "",
    "Enter: open · Escape: back",
  ]);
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
    "Up and Down: select · a: add · r: rename · x: archive or restore",
    "Escape: back",
  ]);
  expect(projectsView([], 0)).toContain("No projects yet.");
});

test("no admin line is wider than 80 columns with a 60-character project name", () => {
  const lines = [...adminMenu("admin"), ...adminMenu("staff"), ...projectsView([{ id: 1, name: "W".repeat(60), active: false }], 0)];
  for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(80);
  expect(projectsView([{ id: 1, name: "W".repeat(60), active: false }], 0)[2]).toEndWith(" · archived");
});
