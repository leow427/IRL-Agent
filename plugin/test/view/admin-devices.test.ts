import type { AdminDevice } from "@irl/shared";
import { expect, test } from "bun:test";
import { devicesAdminView, removeDeviceConfirm } from "../../src/view/admin-devices";
import { ROW_TEXT_WIDTH } from "../../src/view/table";
import { widthOf } from "../../src/view/width";
import { at, MIN, NOW, TZ } from "../support/status-fixtures";

const device = (id: number, over: Partial<AdminDevice> = {}): AdminDevice => ({
  id,
  name: "Test laptop",
  platform: "macOS",
  enrolled_at: "2026-12-01T15:00:00Z",
  last_used_at: at(-5 * MIN),
  limited_until: null,
  user_id: 2,
  user_display_name: "Person B",
  ...over,
});
const LIST = [device(1), device(2, { name: "Second laptop", platform: "Linux", user_id: 3, user_display_name: "Person C", limited_until: "2026-12-15T18:45:00Z" })];
const OPTIONS = { currentDeviceId: 1, filterUserId: null, now: NOW, tz: TZ as string | null };

test("every device shows its person, platform, last use and enrollment in lab time", () => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const v = devicesAdminView(LIST, OPTIONS);
    expect(v.header).toEqual(["2 devices", "Times are in the lab's zone, America/Chicago.", "", "  Person                Device                      Platform"]);
    expect(v.rows).toEqual([
      { key: 1, lines: ["Person B              Test laptop                 macOS       this device", "  Enrolled 2026-12-01 9:00 AM · last used 2026-12-14 1:40 PM"] },
      {
        key: 2,
        lines: [
          "Person C              Second laptop               Linux",
          "  Enrolled 2026-12-01 9:00 AM · last used 2026-12-14 1:40 PM",
          "  First-day limits: limited until Tue 15, 12:45 PM",
        ],
      },
    ]);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("this device and first-day limits are written in words", () => {
  const text = (o: Partial<typeof OPTIONS>) => devicesAdminView(LIST, { ...OPTIONS, ...o }).rows.map((r) => r.lines.join("\n"));
  expect(text({}).map((t) => t.includes("this device"))).toEqual([true, false]);
  expect(text({}).map((t) => t.includes("limited until"))).toEqual([false, true]);
  // A limit that has passed is not shown.
  expect(text({ now: Date.parse("2026-12-15T18:45:00Z") }).join("\n")).not.toContain("limited");
  // A client too old for the service to name its device says so.
  const unknown = devicesAdminView(LIST, { ...OPTIONS, currentDeviceId: null });
  expect(unknown.rows.map((r) => r.lines.join("\n")).join("\n")).not.toContain("this device");
  expect(unknown.header).toContain("This client is too old to know which of these devices it is.");
});

test("the person filter shows only that person's devices and says whose they are", () => {
  const v = devicesAdminView([...LIST, device(4, { user_id: 3, user_display_name: "Person C" })], { ...OPTIONS, filterUserId: 3 });
  expect(v.rows.map((r) => r.key)).toEqual([2, 4]);
  expect(v.header[0]).toBe("2 devices of Person C");
  expect(devicesAdminView([device(1)], OPTIONS).header[0]).toBe("1 device");
  // The filtered person's last device was removed.
  expect(devicesAdminView(LIST, { ...OPTIONS, filterUserId: 9 })).toEqual({ header: ["This person has no devices. Press f to show everyone's."], rows: [] });
  expect(devicesAdminView([], OPTIONS)).toEqual({ header: ["No devices are enrolled."], rows: [] });
});

test("no devices line is wider than 75 columns with an 80-character device name and person name", () => {
  const long = device(1, { name: "D".repeat(80), user_display_name: "W".repeat(80), platform: "P".repeat(32), limited_until: "2026-12-15T18:45:00Z" });
  const v = devicesAdminView([long, device(2, { name: "名".repeat(80), user_display_name: "名".repeat(80) })], { ...OPTIONS, filterUserId: 2 });
  for (const line of v.header) expect(widthOf(line)).toBeLessThanOrEqual(75);
  for (const line of v.rows.flatMap((r) => r.lines)) expect(widthOf(line)).toBeLessThanOrEqual(ROW_TEXT_WIDTH);
  expect(v.rows[0]!.lines[0]).toEndWith("this device");
});

test("a device name with a newline or a tab forges no line of the list or of the question", () => {
  const forged = device(2, { name: "Lap\ntop\tX", user_display_name: "Person\nC" });
  const text = [...devicesAdminView([forged], { ...OPTIONS, filterUserId: 2 }).header, ...devicesAdminView([forged], OPTIONS).rows[0]!.lines, removeDeviceConfirm(forged, false)];
  for (const line of text) expect(line).not.toMatch(/\p{Cc}/u);
  expect(text.at(-1)).toStartWith("Remove Lap top X of Person C?");
  // The columns after it stay in place.
  expect(devicesAdminView([forged], OPTIONS).rows[0]!.lines[0]!.indexOf("macOS")).toBe(50);
});

test("without a status the times are in UTC and say so", () => {
  const v = devicesAdminView(LIST, { ...OPTIONS, tz: null });
  expect(v.header[1]).toBe("Times are in UTC.");
  expect(v.rows[0]!.lines[1]).toBe("  Enrolled 2026-12-01 3:00 PM · last used 2026-12-14 7:40 PM");
});

test("removing the device in use says that it signs you out", () => {
  expect(removeDeviceConfirm(LIST[0]!, null)).toBe(
    "Remove Test laptop of Person B? It stops working at once, and Person B must enroll it again to use it. It may be the device you are using.",
  );
  expect(removeDeviceConfirm(LIST[0]!, true)).toBe("This is the device you are using. Removing it signs you out here, and you must enroll it again.");
  expect(removeDeviceConfirm(LIST[1]!, false)).toBe("Remove Second laptop of Person C? It stops working at once, and Person C must enroll it again to use it.");
});
