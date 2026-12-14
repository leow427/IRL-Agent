import { expect, test } from "bun:test";
import type { ProfileResponse } from "@irl/shared";
import { PROFILE_MAX_CHARS } from "@irl/shared";
import { type AcceptedProfile, acceptanceText, changeLine, dialogTextRows, PROFILE_LIMIT, profileDiff, profileScreen, tooLong } from "../../src/view/profile";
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

test("the diff marks added and removed lines and stops at 40", () => {
  expect(profileDiff("a\nb\nc", "a\nB\nc\nd")).toEqual(["- b", "+ B", "+ d"]);
  expect(profileDiff("same", "same")).toEqual([]);
  // A first profile is all added lines.
  expect(profileDiff("", "one\ntwo")).toEqual(["+ one", "+ two"]);
  const old = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
  const diff = profileDiff(old, "");
  expect(diff).toHaveLength(41);
  expect(diff[39]).toBe("- line 39");
  expect(diff[40]).toBe("… 10 more lines");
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
  expect(own.lines).toContain("- old");
  expect(own.lines).toContain("+ new");
  // A large dialog at 80 columns leaves 74 columns of text.
  for (const l of [own.title, ...own.lines]) expect(widthOf(l)).toBeLessThanOrEqual(74);

  const removed = acceptanceText("old", profile({ body: "new", updated_by_device: "a removed device" }), TZ);
  expect(removed.lines[0]).toBe("Changed from a device since removed, on Mon 14 at 1:15 PM.");
  expect(removed.lines.join(" ")).not.toContain("remove that device");

  const admin = acceptanceText(null, profile({ body: "new", updated_by: "admin", updated_by_device: null }), TZ);
  expect(admin.lines[0]).toBe("Changed by an admin on Mon 14 at 1:15 PM.");
  expect(admin.lines.join(" ")).not.toContain("remove that device");
  // A long line of the profile is wrapped, not cut.
  const long = acceptanceText("", profile({ body: "x".repeat(100) }), TZ);
  for (const l of long.lines) expect(widthOf(l)).toBeLessThanOrEqual(74);
  expect(long.lines.join("").replace(/[^x]/g, "")).toHaveLength(100);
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
  for (const l of acceptanceText(null, profile({ body: "\t".repeat(40) + "deep" }), TZ).lines) expect(widthOf(l)).toBeLessThanOrEqual(74);
});

test("PA-81: a profile too long is named with its length before it is sent", () => {
  expect(PROFILE_LIMIT).toBe(PROFILE_MAX_CHARS);
  expect(tooLong(12345)).toBe("A profile holds at most 8,000 characters. This one has 12,345.");
});

/** A line of about 130 characters, in words, which wraps to two rows of a dialog. */
const longLine = (i: number) => `Line ${i}: ${"word ".repeat(25).trim()}`;

test("the acceptance dialog fits a terminal of 24 rows, its buttons shown, with the diff lines left out counted", () => {
  const body = Array.from({ length: 15 }, (_, i) => longLine(i)).join("\n");
  const text = acceptanceText(null, profile({ body, updated_by: "admin", updated_by_device: null }), TZ, 24);
  // OpenCode puts a dialog a quarter of the way down, with a row of padding. The card adds its title, two blank rows,
  // the buttons and a row of padding.
  expect(6 + 1 + 1 + 1 + text.lines.length + 1 + 1 + 1).toBeLessThanOrEqual(24);
  expect(text.lines.length).toBeLessThanOrEqual(dialogTextRows(24));
  expect(text.buttons).toEqual(["Use the new profile", "Not now"]);
  for (const l of text.lines) expect(widthOf(l)).toBeLessThanOrEqual(74);
  const shown = text.lines.filter((l) => l.startsWith("+ ")).length;
  expect(shown).toBe(4);
  expect(text.lines.at(-1)).toBe("… 11 more lines");
  // A wrapped diff line goes on under its text, after the marker.
  const first = text.lines.indexOf(text.lines.find((l) => l.startsWith("+ "))!);
  expect(text.lines[first + 1]!.startsWith("  ")).toBe(true);
  expect(text.lines[first + 1]!.startsWith("   ")).toBe(false);
});

test("a tall terminal shows up to 40 diff lines, and a change that fits is shown whole", () => {
  const many = acceptanceText("", profile({ body: Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") }), TZ, 200);
  expect(many.lines.filter((l) => l.startsWith("+ "))).toHaveLength(40);
  expect(many.lines.at(-1)).toBe("… 10 more lines");
  const whole = acceptanceText("", profile({ body: Array.from({ length: 15 }, (_, i) => longLine(i)).join("\n") }), TZ, 200);
  expect(whole.lines.filter((l) => l.startsWith("+ "))).toHaveLength(15);
  expect(whole.lines.join("\n")).not.toContain("more lines");
  // With no height given, as before.
  expect(acceptanceText("", profile({ body: Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") }), TZ).lines.at(-1)).toBe("… 10 more lines");
});
