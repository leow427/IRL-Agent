import { AUDIT_ACTIONS, type AuditAction, type AuditEntry } from "@irl/shared";
import { expect, test } from "bun:test";
import { AUDIT_GROUPS, auditSentence, auditView } from "../../src/view/audit";
import { accountNames } from "../../src/view/admin";
import { rowTextWidth } from "../../src/view/table";
import { followColumns, widthOf } from "../../src/view/width";
import { at, TZ } from "../support/status-fixtures";

const entry = (action: string, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 1,
  at: at(0),
  actor_kind: "user",
  actor_user_id: 1,
  actor_device_id: 5,
  action,
  target_kind: "user",
  target_id: "2",
  details: {},
  prev_hash: "",
  hash: "",
  ...over,
});
const NAMES = new Map([
  [1, "Person A"],
  [2, "Person B"],
]);
const LABELS = new Map([
  ["booking.daily_cap_minutes", "Daily booking limit"],
  ["viewer:3", "Person C"],
]);
const say = (e: AuditEntry, names = NAMES) => auditSentence(e, names, LABELS, TZ);

/** An entry of each action as the service writes it, and its sentence. */
const CASES: Record<AuditAction, [Partial<AuditEntry>, string]> = {
  "setup.admin_created": [{ actor_kind: "setup", actor_user_id: null }, "The setup tool created Person B's admin account."],
  "setup.code_issued": [{ actor_kind: "setup", actor_user_id: null, details: { issued_by_kind: "setup" } }, "The setup tool issued a one-time code for Person B."],
  "setup.roster_imported": [
    { actor_kind: "setup", actor_user_id: null, target_id: null, details: { rows_read: 12, created_staff: 3, created_admin: 1, already_present: 8 } },
    "The setup tool imported the roster. Rows read: 12, staff added: 3, admins added: 1, already present: 8.",
  ],
  "user.created": [{ details: { role: "admin" } }, "Person A added Person B as an admin."],
  "user.updated": [
    { details: { name_changed: true, old_role: "staff", new_role: "admin", devices_removed: 2, codes_removed: 1 } },
    "Person A changed Person B's account: a new name, the role from staff to admin, 2 devices removed, 1 unused code removed.",
  ],
  "user.student_id_changed": [{ details: { codes_removed: 1 } }, "Person A changed Person B's student ID, which removed 1 unused code."],
  "user.disabled": [{}, "Person A disabled Person B's account."],
  "code.issued": [{ details: { issued_by_kind: "admin" } }, "Person A issued a one-time code for Person B."],
  "device.enrolled": [{ target_kind: "device", target_id: "5", details: { device_id: 5, platform: "macOS", with_code: true } }, "Person A enrolled device 5 (macOS) with a one-time code."],
  "device.removed": [{ target_kind: "device", target_id: "5", details: { user_id: 2 } }, "Person A removed Person B's device 5."],
  "require_code.changed": [{ target_id: "1", details: { enabled: true } }, "Person A turned on the one-time code for their own new devices."],
  "setting.changed": [{ target_kind: "setting", target_id: "booking.daily_cap_minutes", details: { old: "300", new: "240" } }, 'Person A changed the setting "Daily booking limit" from 300 to 240.'],
  "audit.checkpoint": [
    { actor_kind: "system", actor_user_id: null, target_id: null, details: { last_removed_hash: "ab", removed_count: 3 } },
    "The service removed 3 entries older than the audit log keeps.",
  ],
  "booking.cancelled": [{ target_kind: "booking", target_id: "9", details: { owner_user_id: 2, state_before: "active" } }, "Person A cancelled Person B's booking 9 while it was running."],
  "turn.ended": [{ target_kind: "turn", target_id: "7", details: { holder_user_id: 2, kind: "walk_up" } }, "Person A ended Person B's walk-up turn 7."],
  "maintenance.mode_changed": [{ target_id: null, details: { on: true } }, "Person A turned maintenance mode on."],
  "maintenance.block_created": [
    { target_id: "4", details: { start_at: "2026-12-15T15:00:00Z", end_at: "2026-12-15T17:00:00Z", cancelled_count: 2 } },
    "Person A blocked out 2026-12-15 9:00 AM to 2026-12-15 11:00 AM for maintenance (block 4), which cancelled 2 bookings.",
  ],
  "maintenance.block_removed": [{ target_id: "4" }, "Person A removed maintenance block 4."],
  "profile.changed": [{ details: { by: "admin" } }, "Person A changed Person B's profile."],
  "project.created": [{ target_id: "3" }, "Person A created project 3."],
  "project.updated": [{ target_id: "3", details: { name_changed: true, active: false } }, "Person A renamed and archived project 3."],
  "viewer.created": [{ target_kind: "viewer", target_id: "3" }, "Person A added Person C to the viewers of the web dashboard."],
  "viewer.link_issued": [{ target_kind: "viewer", target_id: "3" }, "Person A made a dashboard link for Person C."],
  "viewer.link_used": [{ actor_kind: "system", actor_user_id: null, target_kind: "viewer", target_id: "3" }, "A browser signed in to the web dashboard with the link of Person C."],
  "viewer.removed": [{ target_kind: "viewer", target_id: "3" }, "Person A removed Person C from the viewers of the web dashboard."],
  "browser.signed_in": [{ target_kind: "user", target_id: "1" }, "Person A signed in a browser to the booking page."],
  "browser.signed_out": [{ target_kind: "user", target_id: "1", details: { count: 2 } }, "Person A signed 2 browsers out of the booking page."],
  "backup.requested": [{ target_kind: null, target_id: null }, "Person A started a backup."],
  "database.restored": [{ actor_kind: "setup", actor_user_id: null, target_kind: null, target_id: null }, "The setup tool replaced the database with an earlier copy."],
  "report.done": [{ target_kind: "report", target_id: "5" }, "Person A marked problem report 5 as done."],
  "report.reopened": [{ target_kind: "report", target_id: "5" }, "Person A opened problem report 5 again."],
  "report.deleted": [{ target_kind: "report", target_id: "5" }, "Person A deleted problem report 5."],
  "alert.acknowledged": [{ target_kind: "alert", target_id: "3", details: { kind: "disk_full" } }, "Person A marked alert 3 as read."],
};

test("a restore of a copy with a broken audit chain says so", () => {
  expect(say(entry("database.restored", { actor_kind: "setup", actor_user_id: null, target_kind: null, target_id: null, details: { allowed_broken_chain_at: 4 } }))).toBe(
    "The setup tool replaced the database with an earlier copy, whose audit log was already changed or damaged at entry 4.",
  );
});

test("every audit action has a sentence in words, with names resolved at view time", () => {
  for (const action of AUDIT_ACTIONS) {
    const [over, sentence] = CASES[action];
    expect(say(entry(action, over))).toBe(sentence);
    expect(sentence).not.toContain("_");
    expect(sentence).not.toContain(action);
    // With details that were lost, it still reads, and names nothing that is undefined.
    expect(say(entry(action, { ...over, target_id: null, details: {} }))).not.toMatch(/undefined|null|NaN|Invalid/);
  }
});

test("the other values of an action's details have words too", () => {
  const rest: Array<[AuditAction, Partial<AuditEntry>, string]> = [
    ["user.created", { details: { role: "staff" } }, "Person A added Person B as staff."],
    ["user.updated", {}, "Person A saved Person B's account with no change."],
    ["user.student_id_changed", { details: { codes_removed: 0 } }, "Person A changed Person B's student ID."],
    ["code.issued", { target_id: "1" }, "Person A issued a one-time code for their own account."],
    ["device.enrolled", { target_id: "5", details: { platform: "Linux", with_code: false } }, "Person A enrolled device 5 (Linux) without a one-time code."],
    ["require_code.changed", { details: { enabled: false } }, "Person A turned off the one-time code for Person B's new devices."],
    ["setting.changed", { target_id: "client.min_version", details: { old: "null", new: '"1.0.0"' } }, 'Person A changed the setting "client.min_version" from not set to "1.0.0".'],
    ["booking.cancelled", { target_id: "9", details: { owner_user_id: 2, state_before: "scheduled" } }, "Person A cancelled Person B's booking 9 before it started."],
    ["turn.ended", { target_id: "7", details: { holder_user_id: 2, kind: "booked" } }, "Person A ended Person B's booked turn 7."],
    ["maintenance.mode_changed", { details: { on: false } }, "Person A turned maintenance mode off."],
    ["project.updated", { target_id: "3", details: { active: true } }, "Person A restored project 3."],
    ["project.updated", { target_id: "3" }, "Person A saved project 3 with no change."],
    ["browser.signed_in", { target_kind: "user", target_id: "1", details: { with_code: false } }, "Person A signed in a browser to the booking page with the student ID."],
  ];
  for (const [action, over, sentence] of rest) expect(say(entry(action, over))).toBe(sentence);
});

test("an action this client does not know still shows, by its name and details", () => {
  expect(say(entry("viewer.added", { details: { viewer_id: 3, ok: true } }))).toBe("viewer.added viewer_id 3, ok true");
  expect(say(entry("constructor"))).toBe("constructor");
});

test("a viewer who was removed reads as viewer and the id", () => {
  expect(say(entry("viewer.removed", { target_kind: "viewer", target_id: "4" }))).toBe("Person A removed viewer 4 from the viewers of the web dashboard.");
});

test("an entry for an account with no known name reads as account and its id", () => {
  expect(say(entry("user.disabled", { actor_user_id: 8, target_id: "9" }))).toBe("account 8 disabled account 9's account.");
});

const view = (o: Partial<Parameters<typeof auditView>[0]> = {}) =>
  auditView({ entries: [entry("user.disabled")], names: NAMES, labels: LABELS, tz: TZ, chain: { ok: true, checked: 12 }, group: null, person: null, more: false, ...o });

test("two people with one name are told apart by their account ids", () => {
  const names = accountNames([[1, "Person B"], [2, "Person B"]]);
  expect(say(entry("user.disabled"), names)).toBe("Person B (account 1) disabled Person B (account 2)'s account.");
  const header = view({ person: accountNames([[123, "W".repeat(80)], [9, "W".repeat(80)]]).get(123)! }).header.join(" ");
  expect(header).toContain("(account 123), newest first.");
});

test("the chain status is written in words, intact or broken at an entry", () => {
  const text = (chain: Parameters<typeof auditView>[0]["chain"]) => view({ chain }).header.join(" ");
  expect(view().header[0]).toBe("Audit log: intact, 12 entries checked.");
  expect(text({ ok: false, broken_at_id: 7 })).toStartWith("Audit log: broken at entry 7. Entries were changed or removed outside the service. ");
  expect(text(null)).not.toContain("Audit log:");
});

test("the header says what is shown, whose times these are and whether older entries follow", () => {
  expect(view().header.slice(1)).toEqual(["Showing everything, newest first.", "Times are in the lab's zone, America/Chicago.", "No older entries follow.", ""]);
  const filtered = view({ group: "Devices", person: "Person B", more: true, tz: null }).header;
  expect(filtered.slice(1)).toEqual(["Showing Devices, about Person B, newest first.", "Times are in UTC.", "Press ] for older entries.", ""]);
  expect(view({ entries: [] }).header.at(-1)).toBe("The audit log is empty.");
  expect(view({ entries: [], group: "Devices" }).header.at(-1)).toBe("No entry matches. Press c to clear the filters.");
});

test("10.2: device enrollments appear with admin actions in one list", () => {
  const enrolled = entry("device.enrolled", { id: 8, at: at(60_000 * 60 * -4), actor_user_id: 2, target_id: "6", details: { platform: "macOS", with_code: false } });
  expect(view({ entries: [entry("user.disabled", { id: 9 }), enrolled] }).rows).toEqual([
    { key: 9, lines: ["2026-12-14 1:45 PM   Person A disabled Person B's account."] },
    { key: 8, lines: ["2026-12-14 9:45 AM   Person B enrolled device 6 (macOS) without a", "                     one-time code."] },
  ]);
});

test("no audit line is wider than 75 columns, and a long sentence wraps with an indent", () => {
  for (const name of ["Person ".repeat(12).slice(0, 80), "W".repeat(80), "名".repeat(80), "Two\nlines"]) {
    const names = new Map([[1, name], [2, name]]);
    const v = view({ entries: AUDIT_ACTIONS.map((a) => entry(a, CASES[a][0])), names, group: "Code requirement", person: name, chain: { ok: false, broken_at_id: 123_456_789 } });
    for (const line of v.header) expect(widthOf(line)).toBeLessThanOrEqual(75);
    for (const { lines } of v.rows) {
      for (const line of lines) {
        expect(widthOf(line)).toBeLessThanOrEqual(rowTextWidth());
        expect(line).not.toContain("\n");
      }
      for (const line of lines.slice(1)) expect(line).toMatch(/^ {21}\S/);
    }
  }
});

test("every audit action belongs to one group", () => {
  for (const action of AUDIT_ACTIONS) expect([action, AUDIT_GROUPS.filter((g) => action.startsWith(g.prefix)).length]).toEqual([action, 1]);
});

test("the Audit log draws in a terminal too narrow for its stamps, down to a width of 0", () => {
  try {
    for (const columns of [27, 10, 0]) {
      followColumns(() => columns);
      const v = view();
      // The sentence goes below its stamp, at the screen's width.
      expect(v.rows[0]!.lines[0]).toStartWith("2026-12-14");
      expect(v.rows[0]!.lines.slice(1).join(" ")).toContain("Person A disabled");
    }
  } finally {
    followColumns();
  }
});

test("PA-423: an actor or a turn of a later release is not taken for a known one", () => {
  expect(say(entry("user.disabled", { actor_kind: "robot" as never, actor_user_id: null }))).toBe("An unknown actor disabled Person B's account.");
  expect(say(entry("turn.ended", { target_id: "4", details: { holder_user_id: 2, kind: "loan" } }))).toBe("Person A ended Person B's turn 4.");
});
