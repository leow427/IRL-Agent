import { expect, test } from "bun:test";
import { choiceTextWidth } from "../../src/view/profile";
import { DEVICES_COPY, devicesView, type DevicesShown } from "../../src/view/devices";
import { widthOf, wrapText } from "../../src/view/width";
import { at, MIN, NOW, TZ } from "../support/status-fixtures";

const list = (over: Partial<DevicesShown> = {}): DevicesShown => ({
  devices: [
    { id: 1, name: "Test laptop", platform: "macOS", enrolled_at: "2026-12-01T15:00:00Z", last_used_at: at(-5 * MIN), limited_until: null, current: true },
    { id: 2, name: "Second laptop", platform: "Linux", enrolled_at: at(-60 * MIN), last_used_at: at(-60 * MIN), limited_until: "2026-12-15T18:45:00Z", current: false },
  ],
  require_code: { enabled: false, enforced_by_role: false },
  ...over,
});

test("devices show this device, last use and first-day limits in words", () => {
  expect(devicesView(list(), TZ, NOW, 1)).toEqual([
    "Your devices · times in the lab's zone, America/Chicago",
    "",
    "One-time code for new devices: off",
    "",
    "  Test laptop · macOS · this device",
    "    Enrolled 2026-12-01 9:00 AM · last used 2026-12-14 1:40 PM",
    "> Second laptop · Linux",
    "    Enrolled 2026-12-14 12:45 PM · last used 2026-12-14 12:45 PM",
    "    First-day limits: limited until Tue 15, 12:45 PM",
    "",
    "Up and Down: select · d: remove it · g: generate a one-time code",
    "c: turn the one-time code on or off · r: refresh · Escape: back",
  ]);
  // A limit that has passed is not shown.
  expect(devicesView(list(), TZ, Date.parse("2026-12-15T19:00:00Z"), 0).join("\n")).not.toContain("limited");
  expect(devicesView(list({ require_code: { enabled: true, enforced_by_role: false } }), TZ, NOW, 0)).toContain("One-time code for new devices: on");
  expect(devicesView(list({ require_code: { enabled: false, enforced_by_role: true } }), TZ, NOW, 0)).toContain("One-time code for new devices: on, always for admin accounts");
});

test("Review Focus 5: device times follow the lab's zone, not the laptop's", () => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    expect(devicesView(list(), TZ, NOW, 0)).toContain("    First-day limits: limited until Tue 15, 12:45 PM");
  } finally {
    // An unset TZ is deleted again: assigning undefined would set the string "undefined".
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("no devices line is wider than 80 columns with a 64-character device name", () => {
  const name = "D".repeat(64);
  const lines = devicesView(
    list({ devices: list().devices.map((d) => ({ ...d, name, platform: "Windows", current: true, limited_until: "2026-12-15T18:45:00Z" })) }),
    TZ,
    NOW,
    0,
  );
  for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(80);
  // The name is cut, and the words after it stay.
  expect(lines[4]).toEndWith("… · Windows · this device");
});

test("the remove question says whether signing in again needs a one-time code, within the dialog's width", () => {
  const [mine, other] = list().devices as [DevicesShown["devices"][number], DevicesShown["devices"][number]];
  const off = { enabled: false, enforced_by_role: false };
  expect(DEVICES_COPY.remove(mine, off)).toBe("Test laptop is the laptop you are using. It is signed out at once and signs in again with your student ID.");
  expect(DEVICES_COPY.remove(other, off)).toBe("Second laptop is signed out and signs in again with your student ID.");
  const code = "Signing in again needs your student ID and a one-time code from another of your devices or from an admin.";
  for (const r of [
    { enabled: true, enforced_by_role: false },
    { enabled: false, enforced_by_role: true },
  ]) {
    expect(DEVICES_COPY.remove(mine, r)).toBe(`Test laptop is the laptop you are using. It is signed out at once. ${code}`);
    expect(DEVICES_COPY.remove(other, r)).toBe(`Second laptop is signed out. ${code}`);
  }
  const long = { ...mine, name: "D".repeat(64) };
  for (const line of wrapText(DEVICES_COPY.remove(long, { enabled: true, enforced_by_role: true }), choiceTextWidth())) expect(widthOf(line)).toBeLessThanOrEqual(choiceTextWidth());
});

test("without a status the times are in UTC, and are not called the lab's", () => {
  const lines = devicesView(list(), null, NOW, 0);
  expect(lines[0]).toBe("Your devices · times in UTC");
  expect(lines).toContain("    Enrolled 2026-12-01 3:00 PM · last used 2026-12-14 7:40 PM");
  expect(DEVICES_COPY.code("ABCD", NOW, null, NOW)).toBe("Code ABCD, valid until 7:45 PM UTC. Enter it on the new laptop.");
  expect(DEVICES_COPY.code("ABCD", NOW, TZ, NOW)).toBe("Code ABCD, valid until 1:45 PM. Enter it on the new laptop.");
});
