import { expect, test } from "bun:test";
import type { DeviceInfo } from "@irl/shared";
import { cardText } from "../../src/view/cards";
import { greetingText, NOTICE_TITLE, RECORDS_TITLE, SIGN_IN, noticeScreen, NOTICE_SCROLL, noticeText, typingFrames, UPDATE_DIALOG, updateToast } from "../../src/view/greeting";
import { dialogTextRows } from "../../src/view/profile";
import { widthOf } from "../../src/view/width";
import { at, NOW, TZ } from "../support/status-fixtures";

const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  id: 2,
  name: "Second laptop",
  platform: "macOS",
  enrolled_at: at(-30 * 60_000),
  last_used_at: at(-30 * 60_000),
  limited_until: null,
  ...over,
});
const ctx = { now: NOW, tz: TZ, rules: null };

test("PA-78: Hello for the first enrollment ever, Hello again afterwards", () => {
  expect(greetingText(true, "Person A")).toBe("Hello, Person A");
  expect(greetingText(false, "Person A")).toBe("Hello again, Person A");
  // The name is cut to 40 characters.
  expect(greetingText(false, "A".repeat(80))).toBe(`Hello again, ${"A".repeat(39)}…`);
});

test("the device notice card names the device, its platform and the time in lab time", () => {
  expect(cardText({ type: "device_notice", device: device() }, ctx)).toEqual({
    title: "A new device was added to your account",
    lines: ["Second laptop (macOS), Mon 14 at 1:15 PM.", "If it was not you, remove it with /devices."],
    buttons: ["It was me", "Open /devices"],
  });
});

test("no greeting or device notice line is wider than 80 columns, with an 80-character name and a 64-character device name", () => {
  for (const first of [true, false]) expect(widthOf(greetingText(first, "W".repeat(80)))).toBeLessThanOrEqual(80);
  const t = cardText({ type: "device_notice", device: device({ name: "D".repeat(64), platform: "P".repeat(32) }) }, ctx);
  expect(t.lines[0]).toStartWith(`${"D".repeat(29)}… (`);
  for (const l of [t.title, ...t.lines]) expect(widthOf(l)).toBeLessThanOrEqual(80);
  for (const l of [SIGN_IN.studentId, SIGN_IN.code, UPDATE_DIALOG.title, UPDATE_DIALOG.message, updateToast("10.20.30").message, NOTICE_TITLE]) expect(widthOf(l)).toBeLessThanOrEqual(80);
});

test("D-52: the typing frames end at 1000 ms with the whole line", () => {
  const text = "Hello again, Person A";
  const frames = typingFrames(text);
  expect(frames.length).toBe(text.length);
  expect(frames[0]).toEqual({ atMs: 48, text: "H" });
  expect(frames.at(-1)).toEqual({ atMs: 1000, text });
  for (let i = 1; i < frames.length; i++) expect(frames[i]!.atMs).toBeGreaterThanOrEqual(frames[i - 1]!.atMs);
  // A character outside the basic plane is typed whole.
  expect(typingFrames("Hi 😀", 400).map((f) => f.text)).toEqual(["H", "Hi", "Hi ", "Hi 😀"]);
});

test("D-51, PA-79 and D-16: the sign-in lines, the update toast and dialog, and the notice dialog use the plan's copy", () => {
  expect(updateToast("0.4.0")).toEqual({ message: "IRL Agent 0.4.0 is available. Start irl again or run irl-update.", variant: "info" });
  expect(SIGN_IN).toEqual({ studentId: "Enter student ID for IRL Agent", code: "One-time code, if your account needs one (Enter to skip)" });
  expect(UPDATE_DIALOG).toEqual({ title: "IRL Agent needs an update", message: "Update: restart irl or run irl-update. The lab's model is paused until then." });
  expect(noticeText({ notice: "Recorded.", usage_rules: "Rules." })).toEqual({ title: NOTICE_TITLE, lines: ["Recorded.", "", "Rules."], buttons: ["OK"] });
  // PA-238: the welcome is for an account's first sign-in ever.
  expect(noticeText({ notice: "Recorded.", usage_rules: "Rules." }, RECORDS_TITLE).title).toBe("What IRL Agent records");
  expect(NOTICE_TITLE).toBe("Welcome to IRL Agent");
});

test("/notice shows the notice, the usage rules and where the memory notes are, within 80 columns", () => {
  const lines = noticeScreen({ notice: `Recorded: when you use the machine.\n${"long ".repeat(30)}`, usage_rules: "IRL projects only." });
  expect(lines.slice(0, 3)).toEqual(["The notice and the usage rules", "", "Recorded: when you use the machine."]);
  expect(lines).toContain("IRL projects only.");
  expect(lines.slice(-3)).toEqual(["Memory notes stay on this laptop. See /memory.", "", "r: refresh · Escape: back"]);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
});

test("PA-424: a notice longer than its dialog scrolls, with its button on screen at any height", () => {
  const n = { notice: "word ".repeat(200), usage_rules: `${"rule ".repeat(200)}end.` };
  const whole = noticeText(n).lines;
  for (let rows = 8; rows <= 60; rows++) {
    const text = noticeText(n, "Notice", rows);
    expect(text.scroll?.lines ?? text.lines).toEqual(whole);
    if (text.scroll) expect(text.lines[0]).toBe(NOTICE_SCROLL);
    expect(text.scroll?.rows ?? 1).toBeGreaterThan(0);
    if (rows >= 15) expect(text.lines.length + (text.scroll?.rows ?? 0)).toBeLessThanOrEqual(dialogTextRows(rows));
  }
});
