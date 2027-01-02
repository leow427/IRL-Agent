import { expect, test } from "bun:test";
import { usageView } from "../../src/view/usage";
import { widthOf } from "../../src/view/width";
import { at, MIN, NOW, TZ } from "../support/status-fixtures";
import { device, totals, usage } from "../support/usage-fixture";

const use = (label: string, a: string, b: string) => label.padEnd(26) + a.padStart(14) + b.padStart(14);
const project = (label: string, ...cols: [string, string, string, string]) =>
  label.padEnd(26) + cols[0].padStart(10) + cols[1].padStart(14) + cols[2].padStart(12) + cols[3].padStart(12);

test("usage shows hours, sessions and tokens by project, bookings, devices and the profile", () => {
  expect(usageView(usage(), TZ, NOW)).toEqual([
    "Your records · times in the lab's zone, America/Chicago",
    "",
    "Account",
    "  Person B · staff · since 2026-12-01",
    "  One-time code for new devices: off",
    "  A keyed hash of your student ID is stored. No one can see it.",
    "",
    use("Time held (hours:minutes)", "Last 7 days", "Last 30 days"),
    use("  Hours held", "0:40", "3:40"),
    use("  Sessions", "2", "4"),
    "",
    project("By project", "Requests", "Machine time", "Tokens in", "Tokens out"),
    "  Robot arm",
    project("    Last 7 days", "12", "0:42", "10,230", "4,100"),
    project("    Last 30 days", "112", "5:02", "110,230", "40,100"),
    "  Old project (archived)",
    project("    Last 7 days", "3", "0:05", "900", "300"),
    project("    Last 30 days", "3", "0:05", "900", "300"),
    "",
    "Bookings",
    "  2026-12-15 9:00 AM to 10:00 AM · scheduled · Robot arm",
    "",
    "Devices",
    "  Test laptop · macOS",
    "    Enrolled 2026-12-01 9:00 AM · last used 2026-12-14 1:40 PM",
    "",
    "Problem reports",
    "  You have sent none.",
    "",
    "Profile",
    "  Changed by an admin on 2026-12-02 9:00 AM.",
    "  Prefers short answers.",
    "",
    "The service also keeps 0 request records and 1 daily total. Save your",
    "records to see each one.",
    "",
    "s: save your records to a file · r: refresh · Escape: back",
  ]);
});

test("usage says so when nothing is recorded, and names no student ID hash when none is stored", () => {
  const lines = usageView(
    usage({
      account: { ...usage().account, student_id_stored: false, require_code: { enabled: true, enforced_by_role: true } },
      turns: [],
      daily_projects: [],
      bookings: [],
      devices: [],
      daily: [],
      profile: { body: "", digest: "d", updated_at: null, updated_by: null, updated_by_device: null },
    }),
    TZ,
    NOW,
  );
  expect(lines.join("\n")).not.toContain("student ID");
  expect(lines).toContain("  One-time code for new devices: on, always for admin accounts");
  expect(lines).toContain(use("  Hours held", "0:00", "0:00"));
  expect(lines).toContain("  No requests named a project in the last 30 days.");
  expect(lines).toContain("  You have no bookings on record.");
  expect(lines).toContain("  No devices are signed in.");
  expect(lines).toContain("  You have no profile.");
});

test("Review Focus 5: the windows and times follow the lab's zone, not the laptop's", () => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    expect(usageView(usage(), TZ, NOW)).toContain(use("  Hours held", "0:40", "3:40"));
  } finally {
    // An unset TZ is deleted again: assigning undefined would set the string "undefined".
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("no line is wider than 80 columns", () => {
  const long = "W".repeat(80);
  const lines = usageView(
    usage({
      account: { ...usage().account, display_name: long },
      projects: [{ id: 1, name: "P".repeat(60), active: false }],
      devices: [{ ...device, name: "D".repeat(64), platform: "Windows", limited_until: at(60 * MIN) }],
      daily_projects: [totals("2026-12-14", 1, 9_999_999, 999_999_999, 999_999_999, 99_999)],
      profile: { body: `${"word ".repeat(40)}\n${"x".repeat(200)}`, digest: "d", updated_at: null, updated_by: null, updated_by_device: null },
    }),
    TZ,
    NOW,
  );
  for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(80);
});

test("PA-18: at the service's cap of 1,000 request records, the screen says only the newest are read and saved", () => {
  const row = { started_at: at(0), duration_ms: 1, ttft_ms: null, prompt_tokens: 1, completion_tokens: 1, stream: true, outcome: "ok", error_code: null, client_version: null, project_id: null, busy_ms: null };
  const text = (n: number) => usageView(usage({ requests: Array.from({ length: n }, () => row) }), TZ, NOW).join(" ");
  expect(text(999)).toContain("The service also keeps 999 request records and 1 daily total.");
  expect(text(1000)).toContain("The service also keeps 1 daily total and may keep more request records than it sends. Only the newest 1,000 reach this laptop, and only they are saved.");
  expect(text(1000)).not.toContain("1,000 request records and");
});

test("without a status the times are in UTC, and are not called the lab's", () => {
  expect(usageView(usage(), null, NOW)[0]).toBe("Your records · times in UTC");
});

test("D-66: usage shows the person's reports whole, with whether an admin has dealt with them", () => {
  const report = (id: number, text: string, done_at: string | null) => ({ id, created_at: "2026-12-14T19:00:00Z", text, details: "IRL Agent 0.9.0", done_at });
  const lines = usageView(usage({ reports: [report(2, "The screen\nstayed empty.", null), report(1, "It was slow.", "2026-12-14T19:30:00Z")] }), TZ, NOW);
  const at = lines.indexOf("Problem reports");
  expect(lines.slice(at, at + 7)).toEqual(["Problem reports", "  2026-12-14 1:00 PM · open", "    The screen", "    stayed empty.", "  2026-12-14 1:00 PM · done", "    It was slow.", ""]);
});
