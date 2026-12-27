import { expect, test } from "bun:test";
import type { AdminUsageResponse, PersonUsage, ProjectUsage } from "@irl/shared";
import { adminUsageView } from "../../src/view/admin-usage";
import { followColumns, widthOf } from "../../src/view/width";

const MIN = 60_000;
const HOUR = 60 * MIN;

const ZERO: AdminUsageResponse["totals"] = {
  held_ms: 0, turns: 0, walk_up_turns: 0, booked_turns: 0, booked_ms: 0, used_ms: 0,
  no_shows: 0, quiet_releases: 0, requests: 0, busy_ms: 0, prompt_tokens: 0, completion_tokens: 0,
};
const person = (user_id: number, display_name: string, o: Partial<PersonUsage> = {}): PersonUsage => ({ ...ZERO, user_id, display_name, ...o });
const project = (project_id: number | null, name: string | null, o: Partial<ProjectUsage> = {}): ProjectUsage => ({
  project_id, name, booked_ms: 0, requests: 0, busy_ms: 0, prompt_tokens: 0, completion_tokens: 0, ...o,
});
const hours = (o: Record<number, number>) => Array.from({ length: 24 }, (_, h) => o[h] ?? 0);

const A = { held_ms: 10 * HOUR, turns: 4, walk_up_turns: 1, booked_turns: 3, booked_ms: 12 * HOUR, used_ms: 9 * HOUR, no_shows: 1, requests: 8000, busy_ms: 5 * HOUR, prompt_tokens: 12_000_000, completion_tokens: 2_000_000 };
const B = { held_ms: 2.5 * HOUR, turns: 3, walk_up_turns: 3, quiet_releases: 2, requests: 412, busy_ms: 30 * MIN, prompt_tokens: 400_000, completion_tokens: 100_000 };

const usage = (o: Partial<AdminUsageResponse> = {}): AdminUsageResponse => ({
  days: 30,
  from: "2026-11-21T06:00:00.000Z",
  to: "2026-12-20T18:00:00.000Z",
  time_zone: "America/Chicago",
  totals: {
    held_ms: 12.5 * HOUR, turns: 7, walk_up_turns: 4, booked_turns: 3, booked_ms: 12 * HOUR, used_ms: 9 * HOUR,
    no_shows: 1, quiet_releases: 2, requests: 8412, busy_ms: 5.5 * HOUR, prompt_tokens: 12_400_000, completion_tokens: 2_100_000,
  },
  queue: { waits: 5, median_ms: 3 * MIN, longest_ms: 65 * MIN },
  hours: hours({ 9: 4.5 * HOUR, 13: 8 * HOUR }),
  people: [person(1, "Person A", A), person(2, "Person B", B)],
  projects: [
    project(7, "Robot arm", { booked_ms: 12 * HOUR, requests: 8000, busy_ms: 5 * HOUR, prompt_tokens: 12_000_000, completion_tokens: 2_000_000 }),
    project(null, null, { requests: 412, busy_ms: 30 * MIN, prompt_tokens: 400_000, completion_tokens: 100_000 }),
  ],
  ...o,
});
const nothing = (o: Partial<AdminUsageResponse> = {}) =>
  usage({ totals: ZERO, queue: { waits: 0, median_ms: null, longest_ms: null }, hours: hours({}), people: [], projects: [], ...o });
const text = (u: AdminUsageResponse) => adminUsageView(u).join(" ");

test("PA-505: people who held the machine at the same time are explained, and only then", () => {
  const note = "Several people used the machine at the same time. The time it was held counts that once, so the hours of the people below can add up to more.";
  expect(text(usage())).not.toContain("at the same time");
  expect(text(usage({ totals: { ...usage().totals, held_ms: 11 * HOUR } }))).toContain(note);
});

test("10.3: hours held per person and per project, booked against used, no-shows, quiet releases, queue waits and the busiest hours are all shown", () => {
  expect(adminUsageView(usage())).toEqual([
    "Last 30 days (Nov 21 to Dec 20, lab time)",
    "Times are hours:minutes.",
    "",
    "Machine held 12:30. Turns started: 7 (4 walk-up, 3 booked).",
    "Booked 12:00, used 9:00 (75 percent). 1 no-show. Cancelled bookings are not",
    "counted.",
    "Quiet releases: 2. Queue waits: 5, median 3 minutes, longest 1 hour 5",
    "minutes.",
    "Requests 8,412, machine time 5:30, tokens 12.4 M in and 2.1 M out.",
    "",
    "Busiest hours (time held)",
    "▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▅▅▁▁▁▁▁▁██▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁",
    "12 AM       6 AM        12 PM       6 PM",
    "Busiest: 1 PM to 2 PM, 8:00 held.",
    "",
    "People                                               No-     Quiet  Machine",
    "                    Held  Turns   Booked     Used  shows  releases     time",
    "Person A           10:00      4    12:00     9:00      1         0     5:00",
    "Person B            2:30      3     0:00     0:00      0         2     0:30",
    "",
    "Projects (machine time, because a turn can serve several)",
    "                      Booked  Requests  Machine time  Tokens in  Tokens out",
    "Robot arm              12:00     8,000          5:00       12 M         2 M",
    "No project              0:00       412          0:30      400 K       100 K",
  ]);
});

test("the busiest hour is named in words", () => {
  expect(text(usage({ hours: hours({ 23: HOUR }) }))).toContain("Busiest: 11 PM to 12 AM, 1:00 held.");
});

test("a turn already open when the window began gives held time and no turn started", () => {
  expect(text(usage({ totals: { ...ZERO, held_ms: 2 * HOUR } }))).toContain("Machine held 2:00. Turns started: 0 (0 walk-up, 0 booked).");
});

test("the share of booked time used is rounded to the nearest percent, and one no-show is singular", () => {
  const booked = (no_shows: number) => text(usage({ totals: { ...ZERO, booked_ms: 3 * HOUR, used_ms: 2 * HOUR, no_shows } }));
  expect(booked(1)).toContain("Booked 3:00, used 2:00 (67 percent). 1 no-show. ");
  expect(booked(2)).toContain("2 no-shows. ");
});

test("nothing booked gives no percentage, no wait gives no median, and no held time names no busiest hour", () => {
  const quiet = usage({ totals: { ...ZERO, quiet_releases: 1, requests: 4 }, queue: { waits: 0, median_ms: null, longest_ms: null }, hours: hours({}) });
  expect(text(quiet)).toContain("No bookings started in these days, not counting cancelled ones.");
  expect(text(quiet)).toContain("Quiet releases: 1. No turn came from the queue.");
  expect(text(quiet)).not.toMatch(/percent|NaN|median|Busiest/);
});

test("projects show machine time, with No project last", () => {
  const lines = adminUsageView(usage());
  expect(lines.at(-2)).toStartWith("Robot arm");
  expect(lines.at(-1)).toStartWith("No project");
  // Walk-up time without a request names no project at all.
  expect(adminUsageView(usage({ projects: [] })).at(-1)).toBe("No bookings or requests in these 30 days, not counting cancelled bookings.");
});

test("a window with no use says so in words", () => {
  expect(adminUsageView(nothing({ days: 7, from: "2026-12-14T06:00:00.000Z" }))).toEqual([
    "Last 7 days (Dec 14 to Dec 20, lab time)",
    "",
    "No turns, bookings or requests in these 7 days, not counting cancelled",
    "bookings.",
  ]);
});

test("the window's dates are written in lab time", () => {
  // Late on December 19 in the lab, which is December 20 in UTC.
  expect(adminUsageView(nothing({ to: "2026-12-20T04:00:00.000Z" }))[0]).toBe("Last 30 days (Nov 21 to Dec 19, lab time)");
});

test("the window's dates have their years when these differ, as a year's window needs", () => {
  const year = nothing({ days: 365, from: "2025-12-21T06:00:00.000Z" });
  expect(adminUsageView(year)[0]).toBe("Last 365 days (Dec 21, 2025 to Dec 20, 2026, lab time)");
  // Still December 31 in the lab.
  expect(adminUsageView({ ...year, days: 7, from: "2026-12-25T06:00:00.000Z", to: "2027-01-01T04:00:00.000Z" })[0]).toBe("Last 7 days (Dec 25 to Dec 31, lab time)");
});

test("a name is measured in columns: one that fills its column stays in it, and a wider one gets its own line", () => {
  const lines = adminUsageView(usage({ people: [person(1, "N".repeat(15), A), person(2, "名".repeat(10), B)] }));
  expect(lines.filter((l) => l.startsWith("NN"))).toEqual([expect.stringMatching(/^N{15} +10:00 /)]);
  const i = lines.indexOf("名".repeat(10));
  expect(lines[i + 1]).toMatch(/^ +2:30 /);
});

test("a long name stands whole on a line above its figures, and people with one name are told apart", () => {
  const lines = adminUsageView(usage({ people: [person(3, "Removed account", B), person(4, "Person B", A), person(5, "Person B", B)], projects: [project(7, "機".repeat(30), { requests: 3 })] }));
  const i = lines.indexOf("Removed account (account 3)");
  expect(lines[i + 1]).toMatch(/^ +2:30 +3 /);
  expect(lines).toContain("Person B (account 4)");
  expect(lines).toContain("Person B (account 5)");
  const p = lines.indexOf("機".repeat(30));
  expect(lines[p + 1]).toMatch(/^ +0:00 +3 /);
});

test("no usage line is wider than 75 columns with 80-character names", () => {
  const big = { ...ZERO };
  for (const k in big) big[k as keyof typeof big] = k.endsWith("_ms") ? 8760 * HOUR : k.endsWith("tokens") ? 999_900_000 : k === "requests" ? 999_999 : 9_999;
  const names = ["N".repeat(80), "名".repeat(80), "Line\nbreak".repeat(8)];
  const lines = adminUsageView(
    usage({
      days: 365,
      totals: big,
      queue: { waits: 99_999, median_ms: 8759 * HOUR + 59 * MIN, longest_ms: 8759 * HOUR + 59 * MIN },
      people: names.map((n, i) => person(i + 1, n, big)),
      projects: names.map((n, i) => project(i + 1, n, big)),
    }),
  );
  expect(lines.filter((l) => widthOf(l) > 75 || /\p{Cc}/u.test(l))).toEqual([]);
  // Only the names are ever cut.
  expect(lines.filter((l) => l.includes("…"))).toHaveLength(6);
});

test("in a narrow terminal the People and Projects tables keep their title and names whole: a name goes on its own line", () => {
  try {
    for (const columns of [70, 60, 50]) {
      followColumns(() => columns);
      const lines = adminUsageView(usage());
      expect(lines.some((l) => l.startsWith("People "))).toBe(true);
      for (const name of ["Person A", "Person B", "Robot arm", "No project"]) expect(lines.some((l) => l === name || l.startsWith(`${name} `))).toBe(true);
      expect(lines.filter((l) => l.startsWith("…"))).toEqual([]);
    }
  } finally {
    followColumns();
  }
});
