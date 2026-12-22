import type { AdminDevice } from "@irl/shared";
import { expect, test } from "bun:test";
import type { AdminUser } from "../../src/core/replies";
import { adminProfileNote, afterAddPrompt, codeShown, disableConfirm, peopleView, profileLines, roleConfirm } from "../../src/view/people";
import { rowTextWidth } from "../../src/view/table";
import { widthOf } from "../../src/view/width";
import { TZ } from "../support/status-fixtures";

const person = (id: number, name: string, over: Partial<AdminUser> = {}): AdminUser => ({
  id,
  display_name: name,
  role: "staff",
  status: "active",
  require_code: { enabled: false, enforced_by_role: false },
  created_at: "2026-12-01T15:00:00Z",
  disabled_at: null,
  device_count: 0,
  ...over,
});
const device = (id: number, user_id: number, last_used_at: string): AdminDevice => ({
  id,
  name: "Test laptop",
  platform: "macOS",
  enrolled_at: "2026-12-01T15:00:00Z",
  last_used_at,
  limited_until: null,
  user_id,
  user_display_name: "Person",
});
const ADMIN = { role: "admin", require_code: { enabled: false, enforced_by_role: true } } as const;
const gone = (id: number, name: string, disabled_at: string) => person(id, name, { status: "disabled", disabled_at });
const OPTIONS = { selfUserId: 1, tz: TZ as string | null };
/** The first line of each row, its columns one space apart. */
const rows = (v: ReturnType<typeof peopleView>) => v.rows.map((r) => r.lines.join("\n").replace(/ {2,}/g, " "));

test("people show role, status, devices, last use and the code requirement in words", () => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const users = [person(1, "Person A", ADMIN), person(2, "Person B"), person(3, "Person C", { require_code: { enabled: true, enforced_by_role: false } })];
    // The newest last use of a person's devices, on the lab's day.
    const devices = [device(1, 1, "2026-12-10T15:00:00Z"), device(2, 1, "2026-12-14T05:30:00Z"), device(3, 1, "2026-12-12T15:00:00Z"), device(4, 3, "2026-12-02T15:00:00Z")];
    const v = peopleView(users, devices, OPTIONS);
    expect(v.header).toEqual([
      "3 active, 0 disabled",
      "Days are in the lab's zone, America/Chicago.",
      "Last used: on current devices. Code: a new device needs a one-time code.",
      "",
      "  Person                         Role   Status    Devices  Last used   Code",
    ]);
    expect(v.rows).toEqual([
      { key: 1, lines: ["Person A (you)                 admin  active          3  2026-12-13  yes"] },
      { key: 2, lines: ["Person B                       staff  active          0  never       no"] },
      { key: 3, lines: ["Person C                       staff  active          1  2026-12-02  yes"] },
    ]);
    expect(v.detail(2)).toEqual(["Person B was added on 2026-12-01."]);
    expect(peopleView(users, devices, { ...OPTIONS, tz: null }).header[1]).toBe("Days are in UTC.");
    expect(rows(peopleView(users, devices, { ...OPTIONS, tz: null }))[0]).toContain("2026-12-14");
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("disabled people come last, newest first, and say disabled", () => {
  const v = peopleView([gone(4, "Person A", "2026-12-02T15:00:00Z"), gone(5, "Person D", "2026-12-09T15:00:00Z"), person(3, "person c"), person(2, "Person B")], [], OPTIONS);
  expect(v.rows.map((r) => r.key)).toEqual([2, 3, 5, 4]);
  expect(v.header[0]).toBe("2 active, 2 disabled");
  // A disabled person's devices are deleted, so their last use is unknown, and they can enroll none.
  expect(rows(v)[2]).toBe("Person D staff disabled 0 - -");
  expect(v.detail(5)).toEqual(["Person D was added on 2026-12-01.", "Disabled on 2026-12-09.", "To give them access again, add them as a new person."]);
});

test("the admin's own row says you", () => {
  const v = peopleView([person(1, "Person A"), person(2, "Person A"), person(3, "W".repeat(80))], [], { ...OPTIONS, selfUserId: 3 });
  expect(rows(v).map((r) => r.split(" staff")[0])).toEqual(["Person A (account 1)", "Person A (account 2)", `${"W".repeat(22)}… (you)`]);
  // A name that is no longer known still has its account.
  expect(rows(peopleView([gone(7, "Removed account", "2025-12-01T15:00:00Z")], [], OPTIONS))[0]).toStartWith("Removed ac… (account 7) staff disabled");
});

test("disabling states every consequence of section 5.7 and that it cannot be undone", () => {
  expect(disableConfirm("Person B")).toBe(
    "Disable Person B? This cannot be undone. Their devices, their profile and their stored student ID are deleted, and their future bookings are cancelled. Their records stay for the retention periods. To give them access again, add them as a new person.",
  );
});

test("promotion to admin states that the devices and unused codes are removed (5.4)", () => {
  expect(roleConfirm("Person B", "admin")).toBe("Make Person B an admin? Their devices are removed and their unused codes are cancelled. They enroll again with a one-time code.");
  expect(roleConfirm("Person B", "staff")).toBe("Make Person B staff? They keep their devices and lose the admin screens.");
});

test("adding an admin is followed by the offer of a one-time code, and adding staff is not", () => {
  expect(afterAddPrompt(person(2, "Person B", ADMIN))).toBe("Issue a one-time code for Person B now? An admin's devices must be enrolled with one.");
  expect(afterAddPrompt(person(2, "Person B"))).toBeNull();
});

test("a code is shown with its person and its end on the lab's clock, or in UTC when the zone is not known", () => {
  const expires = Date.parse("2026-12-14T19:55:00Z");
  expect(codeShown("Person B", "ABCD-1234", expires, TZ)).toBe("One-time code for Person B: ABCD-1234. It works once, until 1:55 PM. Give it to them in person.");
  expect(codeShown("Person B", "ABCD-1234", expires, null)).toContain("until 7:55 PM UTC.");
});

test("a profile says whose it is and who changed it last, and is drawn with no control character", () => {
  const profile = { body: "First.\r\n\tSecond \u001b[31mred.", digest: "d", updated_at: "2026-12-14T19:45:00Z", updated_by: "admin", updated_by_device: null } as const;
  expect(profileLines("Person B", profile, TZ)).toEqual(["The profile of Person B.", "Last changed by an admin on 2026-12-14 1:45 PM.", "", "First.", "    Second  [31mred."]);
  expect(profileLines("Person B", { ...profile, updated_by: "self" }, null)[1]).toBe("Last changed by the person on 2026-12-14 7:45 PM UTC.");
  expect(profileLines("Person B", { body: "", digest: "d", updated_at: null, updated_by: null, updated_by_device: null }, TZ)).toEqual(["The profile of Person B.", "", "The profile is empty."]);
  for (const line of profileLines("W".repeat(80), { ...profile, body: "word ".repeat(60) }, TZ)) expect(widthOf(line)).toBeLessThanOrEqual(75);
  expect(adminProfileNote("Person B")).toBe("Person B is asked to accept your change before their agent uses it.");
});

test("no people line is wider than 75 columns with an 80-character name", () => {
  for (const name of ["W".repeat(80), "名".repeat(80)]) {
    const users = [person(1, name, ADMIN), person(1234, name), gone(3, name, "2026-12-09T15:00:00Z")];
    const v = peopleView(users, [], OPTIONS);
    for (const line of [...v.header, ...users.flatMap((u) => v.detail(u.id))]) expect(widthOf(line)).toBeLessThanOrEqual(75);
    for (const line of v.rows.flatMap((r) => r.lines)) expect(widthOf(line)).toBeLessThanOrEqual(rowTextWidth());
    // The words after a long name stay on screen, and the detail gives the name whole.
    expect(rows(v)[0]).toContain("(account 1) (you) admin active");
    expect(v.detail(1234).join("")).toContain(name);
  }
});

test("a name with a newline or a tab forges no line of the list or of a question", () => {
  const forged = person(2, "Person\nB\tX", ADMIN);
  const v = peopleView([forged], [], OPTIONS);
  const text = [
    ...v.rows[0]!.lines,
    ...v.detail(2),
    disableConfirm(forged.display_name),
    roleConfirm(forged.display_name, "admin"),
    codeShown(forged.display_name, "C", 0, TZ),
    afterAddPrompt(forged)!,
    adminProfileNote(forged.display_name),
    profileLines(forged.display_name, { body: "", digest: "d", updated_at: null, updated_by: null, updated_by_device: null }, TZ)[0]!,
  ];
  for (const line of text) {
    expect(line).toContain("Person B X");
    expect(line).not.toMatch(/\p{Cc}/u);
  }
});

test("PA-423: an account with a status or role of a later release stays on the list", () => {
  const v = peopleView([person(1, "Person A", { role: "unknown" }), person(2, "Person B", { status: "unknown" })], [], { selfUserId: null, tz: TZ });
  expect(v.header[0]).toBe("1 active, 0 disabled, 1 not known");
  expect(v.rows.map((r) => r.lines[0]!.replace(/ {2,}/g, " "))).toEqual(["Person A other active 0 never no", "Person B staff unknown 0 never no"]);
  const p = { body: "", digest: "d", updated_at: "2026-12-01T15:00:00Z", updated_by: "unknown", updated_by_device: null } as const;
  expect(profileLines("Person A", p, TZ)[1]).toStartWith("Last changed on 2026-12-01");
});
