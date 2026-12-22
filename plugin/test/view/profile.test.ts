import { expect, test } from "bun:test";
import type { ProfileResponse } from "@irl/shared";
import { PROFILE_MAX_CHARS } from "@irl/shared";
import type { CardText } from "../../src/view/cards";
import { type AcceptedProfile, acceptanceText, changeLine, dialogTextRows, PROFILE_LIMIT, profileScreen, SCROLL_HINT, tooLong } from "../../src/view/profile";
import { widthOf, wrapText } from "../../src/view/width";
import { at, MIN, TZ } from "../support/status-fixtures";

const profile = (over: Partial<ProfileResponse> = {}): ProfileResponse => ({
  body: "I work on the robot arm.",
  digest: "d2",
  updated_at: at(-30 * MIN),
  updated_by: "self",
  updated_by_device: "Second laptop",
  ...over,
});

/** An accepted copy, by default Person B's own edit from the second laptop at 1:15 PM. */
const copy = (body: string, over: Partial<AcceptedProfile> = {}): AcceptedProfile => {
  const { digest, updated_at, updated_by, updated_by_device } = profile();
  return { digest, body, updated_at, updated_by, updated_by_device, ...over };
};

/** Every line of a dialog's text, the fixed lines then those of its scrolling area. */
const all = (t: CardText) => [...t.lines, ...(t.scroll?.lines ?? [])];

test("the diff marks added and removed lines", () => {
  const diff = (oldBody: string, newBody: string) => acceptanceText(oldBody, profile({ body: newBody }), TZ).scroll!.lines;
  expect(diff("a\nb\nc", "a\nB\nc\nd")).toEqual(["- b", "+ B", "+ d"]);
  expect(diff("same", "same")).toEqual([]);
  // A first profile is all added lines.
  expect(diff("", "one\ntwo")).toEqual(["+ one", "+ two"]);
});

test("9.7: the profile screen shows the copy the agent receives and says when a newer one waits", () => {
  const same = profileScreen({ accepted: copy("I work on the robot arm."), current: profile(), tz: TZ });
  expect(same).toContain("I work on the robot arm.");
  expect(same).toContain("Changed from your device Second laptop on Mon 14 at 1:15 PM.");
  expect(same.join("\n")).not.toContain("A newer profile is waiting for you to accept it.");
  expect(same.join("\n")).not.toContain("a: review and accept");

  // The shown copy keeps its own change line, never the one of the profile waiting.
  const newer = profile({ body: "New text.", updated_at: at(-5 * MIN), updated_by: "admin", updated_by_device: null });
  const waiting = profileScreen({ accepted: copy("Old text."), current: newer, tz: TZ });
  expect(waiting).toContain("Old text.");
  expect(waiting).not.toContain("New text.");
  expect(waiting).toContain("A newer profile is waiting for you to accept it.");
  expect(waiting).toContain("Changed from your device Second laptop on Mon 14 at 1:15 PM.");
  expect(waiting.join("\n")).not.toContain("Changed by an admin");
  expect(waiting.join("\n")).toContain("a: review and accept");

  // A first profile not yet accepted: the agent receives none.
  const first = profileScreen({ accepted: null, current: profile(), tz: TZ });
  expect(first).toContain("A newer profile is waiting for you to accept it.");
  expect(first).toContain("Your agent receives no profile.");
  // No profile anywhere.
  expect(profileScreen({ accepted: null, current: profile({ body: "", updated_at: null, updated_by: null, updated_by_device: null }), tz: TZ })).toContain(
    "Your agent receives no profile.",
  );
  // The service cannot be reached: the accepted copy is still shown.
  const offline = profileScreen({ accepted: copy("Old text."), current: null, tz: TZ });
  expect(offline).toContain("Old text.");
  expect(offline.join("\n")).toContain("The lab service cannot be reached.");
});

test("the acceptance dialog fits its width with a 64-character device name and reads well for a removed device", () => {
  const own = acceptanceText("old", profile({ body: "new", updated_by_device: "D".repeat(64) }), TZ);
  expect(own.title).toBe("Your profile has changed");
  expect(own.buttons).toEqual(["Use the new profile", "Not now"]);
  expect(own.lines.join(" ")).toContain(`Changed from your device ${"D".repeat(29)}… on Mon 14 at 1:15 PM.`);
  expect(own.lines).toContain("Your agent gets it only after you accept it.");
  expect(own.lines).toContain("If you did not make this change, remove that device with /devices.");
  expect(own.scroll!.lines).toContain("- old");
  expect(own.scroll!.lines).toContain("+ new");
  // A large dialog at 80 columns leaves 74 columns of text.
  for (const l of [own.title, ...all(own)]) expect(widthOf(l)).toBeLessThanOrEqual(74);

  const removed = acceptanceText("old", profile({ body: "new", updated_by_device: "a removed device" }), TZ);
  expect(removed.lines[0]).toBe("Changed from a device since removed, on Mon 14 at 1:15 PM.");
  expect(removed.lines.join(" ")).not.toContain("remove that device");

  const admin = acceptanceText(null, profile({ body: "new", updated_by: "admin", updated_by_device: null }), TZ);
  expect(admin.lines[0]).toBe("Changed by an admin on Mon 14 at 1:15 PM.");
  expect(admin.lines.join(" ")).not.toContain("remove that device");
  // A long line of the profile is wrapped, not cut.
  const long = acceptanceText("", profile({ body: "x".repeat(100) }), TZ);
  for (const l of all(long)) expect(widthOf(l)).toBeLessThanOrEqual(74);
  expect(all(long).join("").replace(/[^x]/g, "")).toHaveLength(100);
});

test("the change line is null for an account with no profile", () => {
  expect(changeLine(profile({ updated_at: null, updated_by: null, updated_by_device: null }), TZ)).toBeNull();
});

test("no line of the screen is wider than the 75 columns left at 80 columns by the padding and the scroll bar", () => {
  const long = profile({ body: `${"w".repeat(200)}\n${"word ".repeat(60)}\n漢字`.repeat(3), updated_by_device: "D".repeat(64) });
  for (const accepted of [null, copy("short"), copy(long.body, { updated_by_device: "D".repeat(64) })]) {
    for (const l of profileScreen({ accepted, current: long, tz: TZ })) expect(widthOf(l)).toBeLessThanOrEqual(75);
  }
  const lines = profileScreen({ accepted: copy(long.body), current: null, tz: TZ });
  for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(75);
  expect(lines).toContain("w".repeat(75));
});

test("indentation is kept on every wrapped line, and tabs are measured as the spaces a terminal draws", () => {
  expect(wrapText("  - nested item", 76)).toEqual(["  - nested item"]);
  expect(wrapText(`    ${"word ".repeat(20).trim()}`, 30)).toEqual(Array.from({ length: 4 }, () => "    word word word word word"));
  expect(wrapText("\tcode()", 76)).toEqual(["    code()"]);
  const screen = profileScreen({ accepted: copy(`- item\n  - nested\n\t${"\t".repeat(30)}tabbed ${"x".repeat(60)}`), current: null, tz: TZ });
  expect(screen).toContain("  - nested");
  for (const l of screen) expect(widthOf(l)).toBeLessThanOrEqual(75);
  for (const l of all(acceptanceText(null, profile({ body: "\t".repeat(40) + "deep" }), TZ))) expect(widthOf(l)).toBeLessThanOrEqual(74);
});

test("PA-81: a profile too long is named with its length before it is sent", () => {
  expect(PROFILE_LIMIT).toBe(PROFILE_MAX_CHARS);
  expect(tooLong(12345)).toBe("A profile holds at most 8,000 characters. This one has 12,345.");
});

/** A line of about 130 characters, in words, which wraps to two rows of a dialog. */
const longLine = (i: number) => `Line ${i}: ${"word ".repeat(25).trim()}`;

/** A rewrite of 15 lines of about 130 characters each: 30 diff lines, each wrapped to two rows of a dialog. */
const rewrite = () => ({
  accepted: Array.from({ length: 15 }, (_, i) => `Old ${longLine(i)}`).join("\n"),
  profile: profile({ body: Array.from({ length: 15 }, (_, i) => longLine(i)).join("\n"), updated_by: "admin", updated_by_device: null }),
});

test("the acceptance dialog holds the whole change, in a scrolling area that fits a terminal of 24 rows with its hint and buttons", () => {
  const { accepted, profile: p } = rewrite();
  const text = acceptanceText(accepted, p, TZ, 24);
  const scroll = text.scroll!;
  // Every diff line is there, unwrapped back to its text, and none is cut or counted.
  const joined = scroll.lines.join(" ").replace(/ {2,}/g, " ");
  for (let i = 0; i < 15; i++) {
    expect(joined).toContain(`- Old ${longLine(i)}`);
    expect(joined).toContain(`+ ${longLine(i)}`);
  }
  expect(all(text).join("\n")).not.toContain("more lines");
  expect(text.lines).toContain(SCROLL_HINT);
  // OpenCode puts a dialog a quarter of the way down, with a row of padding. The card adds its title, two blank rows,
  // the buttons and a row of padding.
  expect(6 + 1 + 1 + 1 + text.lines.length + scroll.rows + 1 + 1 + 1).toBeLessThanOrEqual(24);
  expect(text.lines.length + scroll.rows).toBeLessThanOrEqual(dialogTextRows(24));
  expect(scroll.rows).toBeGreaterThan(0);
  expect(scroll.rows).toBeLessThan(scroll.lines.length);
  expect(text.buttons).toEqual(["Use the new profile", "Not now"]);
  for (const l of all(text)) expect(widthOf(l)).toBeLessThanOrEqual(74);
  // A wrapped diff line goes on under its text, after the marker.
  expect(scroll.lines[1]!.startsWith("  ")).toBe(true);
  expect(scroll.lines[1]!.startsWith("   ")).toBe(false);
});

test("on a short terminal the dialog uses no more rows than the cut it replaces, and keeps one row of the change", () => {
  const { accepted } = rewrite();
  const own = profile({ body: "New text.", updated_by_device: "D".repeat(40) });
  const text = acceptanceText(accepted, own, TZ, 15);
  // The change line wraps to two rows, and the own-edit lines take two more.
  expect(text.lines.indexOf(SCROLL_HINT)).toBe(4);
  // The cut showed the header, a blank row and the count of the lines not shown.
  expect(text.lines.length + text.scroll!.rows).toBeLessThanOrEqual(4 + 1 + 1);
  expect(text.scroll!.rows).toBe(1);
});

test("a change that fits shows no hint, more than 40 diff lines are all shown, and a taller terminal refits the area", () => {
  const short = acceptanceText("old", profile({ body: "new" }), TZ, 24);
  expect(short.lines).not.toContain(SCROLL_HINT);
  expect(short.scroll).toEqual({ lines: ["- old", "+ new"], rows: 2 });
  const many = acceptanceText("", profile({ body: Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") }), TZ);
  expect(many.scroll!.lines).toHaveLength(50);
  expect(many.scroll!.rows).toBe(50);
  expect(many.lines).not.toContain(SCROLL_HINT);
  const { accepted, profile: p } = rewrite();
  const tall = acceptanceText(accepted, p, TZ, 100);
  expect(tall.lines).not.toContain(SCROLL_HINT);
  expect(tall.scroll!.rows).toBe(60);
  expect(acceptanceText(accepted, p, TZ, 24).scroll!.rows).toBeLessThan(60);
});

test("PA-423: a change by an actor of a later release is dated and names nobody", () => {
  expect(changeLine({ updated_at: at(-30 * MIN), updated_by: "unknown", updated_by_device: "Second laptop" }, TZ)).toBe("Changed on Mon 14 at 1:15 PM.");
});

test("without a status the change is dated in UTC, and says so", () => {
  expect(changeLine(profile(), null)).toMatch(/ [AP]M UTC\.$/);
  expect(acceptanceText("old", profile({ body: "new" }), null).lines.join(" ")).toContain("M UTC.");
  expect(profileScreen({ accepted: copy("Old text."), current: null, tz: null }).join(" ")).toContain("M UTC.");
});
