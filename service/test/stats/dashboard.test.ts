import { afterEach, beforeEach, expect, test } from "bun:test";
import { disableUser } from "../../src/identity/users";
import { createProject, updateProject } from "../../src/records/projects";
import { recordRequest, type RequestRecord } from "../../src/records/requests";
import { REMOVED_NAME } from "../../src/records/retention";
import { createTurnEngine } from "../../src/scheduler/turns";
import type { SettingKey } from "../../src/settings";
import { DASHBOARD_PERIODS, dashboardData, type DashboardPeriod } from "../../src/stats/dashboard";
import { usageStats } from "../../src/stats/usage";
import { insertSample } from "../../src/telemetry/samples";
import { TEST_ENGINE_READING } from "../support/harness";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ms = (iso: string) => Date.parse(iso);
const setup = { kind: "setup" } as const;

let t: SharingTestContext;
let a: number;
let b: number;
let robot: number;
let laser: number;

/** A context whose clock starts at `start`, with two people whose accounts are from `since`, and two projects. */
function setUp(start: string, since = "2020-01-01T00:00Z") {
  t?.cleanup();
  t = createSharingTestContext({ start: ms(start) });
  a = t.user("Person A").user.id;
  b = t.user("Person B").user.id;
  t.ctx.db.run("UPDATE users SET created_at = ?", ms(since));
  robot = createProject(t.ctx, "Robot arm", setup).id;
  laser = createProject(t.ctx, "Laser cutter guide", setup).id;
}
beforeEach(() => setUp("2026-12-19T18:00Z")); // a Saturday at noon in the lab, America/Chicago
afterEach(() => t.cleanup());

const data = (period: DashboardPeriod = "this-month", week: string | null = null) => dashboardData(t.ctx, { period, week });
const set = (key: SettingKey, value: unknown) => t.ctx.settings.set(key, value, setup);

const turn = (userId: number, start: string, end: string | null, queuedAt: string | null = null): number =>
  t.ctx.db.run(
    "INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason, queued_at) VALUES (?, 'walk_up', ?, ?, ?, ?)",
    userId,
    ms(start),
    end === null ? null : ms(end),
    end === null ? null : "released",
    queuedAt === null ? null : ms(queuedAt),
  ).lastInsertRowid;

const request = (userId: number, at: string, r: Partial<RequestRecord> = {}) =>
  recordRequest(t.ctx, {
    userId,
    turnId: null,
    startedAt: ms(at),
    durationMs: 1000,
    busyMs: 1000,
    ttftMs: null,
    promptTokens: 10,
    completionTokens: 5,
    stream: true,
    outcome: "ok",
    errorCode: null,
    httpStatus: 200,
    clientVersion: null,
    projectId: null,
    ...r,
  });

test("each period starts at a lab-local midnight", () => {
  const now = ms("2026-12-19T18:00Z");
  expect(data("this-month")).toMatchObject({ now, timeZone: "America/Chicago", period: { id: "this-month", from: ms("2026-12-01T06:00Z"), to: now } });
  expect(data("last-month").period).toEqual({ id: "last-month", from: ms("2026-11-01T05:00Z"), to: ms("2026-12-01T06:00Z") }); // from daylight saving time
  expect(data("90d").period).toEqual({ id: "90d", from: ms("2026-09-21T05:00Z"), to: now });
  expect(data("365d").period).toEqual({ id: "365d", from: ms("2025-12-20T06:00Z"), to: now });
  // Still December 31 in the lab, and then January.
  setUp("2027-01-01T05:30Z");
  expect(data("this-month").period.from).toBe(ms("2026-12-01T06:00Z"));
  setUp("2027-01-01T06:30Z");
  expect(data("this-month").period.from).toBe(ms("2027-01-01T06:00Z"));
  expect(data("last-month").period).toMatchObject({ from: ms("2026-12-01T06:00Z"), to: ms("2027-01-01T06:00Z") });
});

test("90 and 365 days give the same figures as the Usage screen", () => {
  turn(a, "2025-12-20T05:00Z", "2025-12-20T08:00Z"); // two hours in the year
  turn(a, "2026-02-10T15:00Z", "2026-02-10T18:00Z", "2026-02-10T14:00Z");
  turn(b, "2026-12-10T15:00Z", "2026-12-10T16:30Z", "2026-12-10T14:50Z");
  turn(b, "2026-12-11T15:00Z", "2026-12-11T15:30Z", "2026-12-11T14:40Z");
  // Its project has booked time in the 90 days, and no machine time.
  const missed = seedBooking(t, a, ms("2026-12-12T15:00Z"), ms("2026-12-12T16:00Z"), "no_show");
  t.ctx.db.run("UPDATE bookings SET project_id = ? WHERE id = ?", robot, missed.id);
  request(a, "2026-02-10T15:10Z", { projectId: robot, busyMs: 7000 });
  request(b, "2026-12-10T15:10Z", { projectId: laser, busyMs: 3000 });
  request(b, "2026-12-10T15:20Z", { busyMs: 9000 });
  for (const days of [90, 365] as const) {
    const u = usageStats(t.ctx, days);
    const d = data(`${days}d`);
    expect(d.use).toMatchObject({ heldMs: u.totals.held_ms, people: u.people.filter((p) => p.held_ms > 0).length });
    expect(d.byPerson).toEqual(u.people.filter((p) => p.held_ms > 0).map((p) => ({ name: p.display_name, heldMs: p.held_ms })));
    expect(d.byProject).toEqual(u.projects.filter((p) => p.busy_ms > 0).map((p) => ({ name: p.name, busyMs: p.busy_ms })));
    expect(d.enough).toEqual({ waits: u.queue.waits, medianMs: u.queue.median_ms, longestMs: u.queue.longest_ms, hours: u.hours, noShows: 1 });
    expect(d.worth.tokens).toBe(u.totals.prompt_tokens + u.totals.completion_tokens);
    expect(d.use.weeks.reduce((sum, w) => sum + w.heldMs, 0)).toBe(d.use.heldMs);
  }
  // Person A has only a no-show in the 90 days, so no hours and no use.
  expect(data("90d")).toMatchObject({
    use: { people: 1 },
    byPerson: [{ name: "Person B", heldMs: 2 * HOUR }],
    byProject: [{ name: "Laser cutter guide", busyMs: 3000 }, { name: null, busyMs: 9000 }],
  });
  expect(data("365d").use).toMatchObject({ people: 2, heldMs: 7 * HOUR });
});

test("the period before has the same length, and is left out when the records do not cover it", () => {
  // 18.5 days before December 1 at midnight: from November 12 at noon.
  turn(a, "2026-11-12T17:00Z", "2026-11-12T19:00Z"); // one hour of it inside
  turn(b, "2026-12-01T05:00Z", "2026-12-01T07:00Z"); // across the boundary: an hour on each side
  expect(data().use).toMatchObject({ heldMs: HOUR, before: { heldMs: 2 * HOUR, days: 19 } });
  // A month with a 25-hour day is still 30 days.
  expect(data("last-month").use.before).toEqual({ heldMs: 0, days: 30 });
  expect(data("90d").use.before).toMatchObject({ days: 90 });
  // The default retention of a year does not reach back two.
  expect(data("365d").use.before).toBeNull();
  for (const key of ["retention.turns_days", "retention.bookings_days", "retention.daily_totals_days"] as const) set(key, 800);
  expect(data("365d").use.before).not.toBeNull();
  // The shortest of the three decides.
  for (const key of ["retention.turns_days", "retention.bookings_days", "retention.daily_totals_days"] as const) {
    set(key, 30);
    expect([key, data().use.before]).toEqual([key, null]);
    set(key, 365);
  }
  // Person A's account is the first one.
  t.ctx.db.run("UPDATE users SET created_at = ? WHERE id = ?", ms("2026-12-18T00:00Z"), b);
  expect(data().use.before).not.toBeNull();
  t.ctx.db.run("UPDATE users SET created_at = ?", ms("2026-12-09T18:00Z"));
  expect(data().use.before).toBeNull();
  // 9 AM on the first: no whole day to compare.
  setUp("2026-12-01T15:00Z");
  expect(data().use.before).toBeNull();
  setUp("2026-12-02T06:00Z");
  expect(data().use.before).toEqual({ heldMs: 0, days: 1 });
});

test("weeks run Monday to Sunday in lab time, clipped to the period, with held time and people", () => {
  turn(a, "2026-11-01T06:30Z", "2026-11-01T08:30Z"); // across the hour that repeats
  turn(a, "2026-11-02T05:30Z", "2026-11-02T06:30Z"); // Sunday 11:30 PM to Monday 12:30 AM
  turn(b, "2026-11-03T15:00Z", "2026-11-03T16:00Z");
  // November 1 is a Sunday of 25 hours, and the last day is a Monday.
  expect(data("last-month").use.weeks).toEqual([
    { from: ms("2026-11-01T05:00Z"), to: ms("2026-11-02T06:00Z"), heldMs: 2.5 * HOUR, people: 1 },
    { from: ms("2026-11-02T06:00Z"), to: ms("2026-11-09T06:00Z"), heldMs: 1.5 * HOUR, people: 2 },
    { from: ms("2026-11-09T06:00Z"), to: ms("2026-11-16T06:00Z"), heldMs: 0, people: 0 },
    { from: ms("2026-11-16T06:00Z"), to: ms("2026-11-23T06:00Z"), heldMs: 0, people: 0 },
    { from: ms("2026-11-23T06:00Z"), to: ms("2026-11-30T06:00Z"), heldMs: 0, people: 0 },
    { from: ms("2026-11-30T06:00Z"), to: ms("2026-12-01T06:00Z"), heldMs: 0, people: 0 },
  ]);
  // These 90 days start on a Monday, and the week that ends with the change has 169 hours.
  const weeks = data("90d").use.weeks;
  expect(weeks).toHaveLength(13);
  expect(weeks[0]).toMatchObject({ from: ms("2026-09-21T05:00Z"), to: ms("2026-09-28T05:00Z") });
  expect(weeks[5]).toEqual({ from: ms("2026-10-26T05:00Z"), to: ms("2026-11-02T06:00Z"), heldMs: 2.5 * HOUR, people: 1 });
  expect(weeks.at(-1)).toMatchObject({ from: ms("2026-12-14T06:00Z"), to: ms("2026-12-19T18:00Z") });
  // The change in spring: a week of 167 hours.
  setUp("2026-03-20T15:00Z");
  expect(data().use.weeks.map((w) => [w.from, (w.to - w.from) / HOUR])).toEqual([
    [ms("2026-03-01T06:00Z"), 24],
    [ms("2026-03-02T06:00Z"), 167],
    [ms("2026-03-09T05:00Z"), 168],
    [ms("2026-03-16T05:00Z"), 4 * 24 + 10],
  ]);
});

test("an open turn counts to now in this period, and to the end of an earlier one", () => {
  turn(a, "2026-12-01T05:00Z", null);
  const open = data();
  expect(open.use).toMatchObject({ people: 1, heldMs: 18.5 * DAY });
  expect(open.use.weeks.at(-1)).toMatchObject({ heldMs: 5.5 * DAY, people: 1 });
  expect(data("last-month").use).toMatchObject({ people: 1, heldMs: HOUR });
});

test("the turn list holds the turns that started in the chosen week, with their projects", () => {
  const late = turn(a, "2026-11-09T05:30Z", "2026-11-09T07:00Z"); // Sunday 11:30 PM to Monday 1 AM
  const monday = turn(b, "2026-11-09T06:00Z", "2026-11-09T06:30Z");
  turn(b, "2026-11-01T04:59Z", "2026-11-01T06:00Z"); // started before the period
  const last = turn(b, "2026-12-01T05:30Z", "2026-12-01T07:00Z"); // ends in the next month
  request(a, "2026-11-09T05:40Z", { turnId: late, projectId: robot, busyMs: 100 });
  request(a, "2026-11-09T05:50Z", { turnId: late, projectId: laser, busyMs: 900 });
  request(b, "2026-11-09T06:10Z", { turnId: monday, projectId: robot });
  request(b, "2026-12-01T05:40Z", { turnId: last, projectId: robot });

  const first = data("last-month", "2026-11-04").week;
  expect(first).toEqual({
    from: ms("2026-11-02T06:00Z"),
    to: ms("2026-11-09T06:00Z"),
    // The week before is cut to one day, and its link is a day of the period.
    previous: "2026-11-01",
    next: "2026-11-09",
    turns: [{ name: "Person A", startedAt: ms("2026-11-09T05:30Z"), endedAt: ms("2026-11-09T07:00Z"), projects: ["Laser cutter guide", "Robot arm"], purpose: "projects" }],
  });
  expect(data("last-month", first.next).week.turns.map((x) => x.startedAt)).toEqual([ms("2026-11-09T06:00Z")]);
  expect(data("last-month", first.previous).week).toMatchObject({ from: ms("2026-11-01T05:00Z"), previous: null, next: "2026-11-02", turns: [] });
  // The latest week holds the turn that went on into December, with its real end.
  expect(data("last-month").week).toMatchObject({ previous: "2026-11-23", next: null, turns: [{ startedAt: ms("2026-12-01T05:30Z"), endedAt: ms("2026-12-01T07:00Z") }] });
});

test("the links lead through every week of a period, forward and back", () => {
  for (const period of DASHBOARD_PERIODS) {
    const weeks = data(period).use.weeks.map((w) => w.from);
    const back: number[] = [];
    // Bounded, so a link that leads nowhere fails the test.
    for (let day: string | null = null; back.length < 60; ) {
      const { week } = data(period, day);
      back.unshift(week.from);
      if (week.next !== null) expect(data(period, week.next).week.from).toBe(back[1]!);
      if ((day = week.previous) === null) break;
    }
    expect(back).toEqual(weeks);
  }
});

test("an unknown week shows the latest one", () => {
  const latest = ms("2026-11-30T06:00Z");
  for (const week of [null, "", "2026-13-40", "2026-11-31", "2026-11-4", "2026-11-04T00:00Z", "soon", "2026-10-31", "2026-12-01"]) {
    expect([week, data("last-month", week).week.from]).toEqual([week, latest]);
  }
  expect(data("last-month", "2026-11-01").week.from).toBe(ms("2026-11-01T05:00Z"));
  expect(data("last-month", "2026-11-30").week.from).toBe(latest);
});

test("a turn reads as its projects, no project given, not used, or under way", () => {
  const both = turn(a, "2026-12-14T15:00Z", "2026-12-14T16:00Z");
  const none = turn(a, "2026-12-14T17:00Z", "2026-12-14T18:00Z");
  turn(a, "2026-12-14T19:00Z", "2026-12-14T20:00Z");
  request(a, "2026-12-14T15:10Z", { turnId: both, busyMs: 9000 });
  request(a, "2026-12-14T15:20Z", { turnId: both, projectId: robot, busyMs: 1000 });
  request(a, "2026-12-14T17:10Z", { turnId: none });
  const admitted = t.engine.admit(b);
  if (!admitted.ok) throw new Error("the machine was not free");
  t.clock.advance(MIN);
  const list = (): unknown[] => data().week.turns.map((x) => [x.purpose, x.projects, x.endedAt === null]);
  const ended: unknown[] = [["projects", ["Robot arm"], false], ["none_given", [], false], ["not_used", [], false]];
  expect(list()).toEqual([...ended, ["under_way", [], true]]);
  expect(data().current).toEqual({ name: "Person B", since: ms("2026-12-19T18:00Z"), projects: [] });

  request(b, "2026-12-19T18:00Z", { turnId: admitted.turn.id, projectId: laser });
  expect(list()).toEqual([...ended, ["projects", ["Laser cutter guide"], true]]);
  // The current turn does not depend on the period.
  for (const period of DASHBOARD_PERIODS) expect(data(period).current!.projects).toEqual(["Laser cutter guide"]);
});

test("the next booking is the earliest scheduled one after now, whatever the period", () => {
  expect(data().next).toBeNull();
  seedBooking(t, a, ms("2026-12-19T22:00Z"), ms("2026-12-19T23:00Z"));
  seedBooking(t, a, ms("2026-12-19T19:00Z"), ms("2026-12-19T20:00Z"), "cancelled");
  const { id } = seedBooking(t, b, ms("2026-12-19T21:00Z"), ms("2026-12-19T22:00Z"));
  // One whose person has not come yet starts now, not next.
  t.ctx.db.run("INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (?, ?, ?, 'scheduled', 0)", a, t.clock.now(), t.clock.now() + HOUR);
  expect(data("last-month").next).toEqual({ name: "Person B", startAt: ms("2026-12-19T21:00Z"), project: null });
  t.ctx.db.run("UPDATE bookings SET project_id = ? WHERE id = ?", robot, id);
  expect(data("365d").next!.project).toBe("Robot arm");
});

test("archived projects keep their names, and disabled people appear under the name the service holds", () => {
  const id = turn(a, "2026-12-14T15:00Z", "2026-12-14T16:00Z");
  request(a, "2026-12-14T15:10Z", { turnId: id, projectId: robot });
  updateProject(t.ctx, robot, { active: false }, setup);
  disableUser(t.ctx, a, setup);
  const names = () => {
    const d = data();
    return [d.week.turns[0]!.name, d.byPerson[0]!.name, d.week.turns[0]!.projects, d.byProject[0]!.name];
  };
  expect(names()).toEqual(["Person A", "Person A", ["Robot arm"], "Robot arm"]);
  t.ctx.db.run("UPDATE users SET display_name = ? WHERE id = ?", REMOVED_NAME, a);
  expect(names()).toEqual([REMOVED_NAME, REMOVED_NAME, ["Robot arm"], "Robot arm"]);
});

test("a cost is null without its price, and zero with a price of zero", () => {
  request(a, "2026-12-14T15:10Z", { promptTokens: 1_500_000, completionTokens: 500_000 });
  for (let i = 0; i < 240; i++) insertSample(t.ctx.db, ms("2026-12-19T16:00Z") + i * 15_000, { ...TEST_ENGINE_READING, gpuPowerW: 400 });
  expect(data().worth).toEqual({ tokens: 2_000_000, serviceCost: null, kwh: 0.4, coveredPct: 100 / (18.5 * 24), electricityCost: null });
  set("dashboard.price_per_million_tokens", 0.5);
  expect(data().worth).toMatchObject({ serviceCost: 1, electricityCost: null });
  set("dashboard.price_per_kwh", 0.15);
  expect(data().worth.electricityCost).toBeCloseTo(0.06, 10);
  set("dashboard.price_per_million_tokens", 0);
  set("dashboard.price_per_kwh", 0);
  expect(data().worth).toMatchObject({ serviceCost: 0, electricityCost: 0 });
});

test("the readings never cover more than the whole period", () => {
  setUp("2026-12-01T06:00:05Z");
  insertSample(t.ctx.db, ms("2026-12-01T06:00:01Z"), TEST_ENGINE_READING);
  expect(data().worth.coveredPct).toBe(100);
});

test("the failed share covers the request retention only, and says from when", () => {
  request(a, "2026-12-14T15:00Z");
  request(a, "2026-12-14T15:01Z", { outcome: "cancelled", errorCode: "client_disconnected" });
  request(a, "2026-12-14T15:02Z", { outcome: "error", errorCode: "stalled" });
  request(a, "2026-12-14T15:03Z", { outcome: "refused", errorCode: "machine_busy" });
  // A record past its retention that the nightly job has not deleted yet.
  request(a, "2026-09-20T17:59Z", { outcome: "error", errorCode: "stalled" });
  expect(data().reliability).toEqual({ requests: 3, errors: 1, countedFrom: null, offlineMs: 0 });
  expect(data("90d").reliability.countedFrom).toBeNull();
  expect(data("365d").reliability).toMatchObject({ requests: 3, errors: 1, countedFrom: ms("2026-09-20T18:00Z") });
  // Nothing of last month is left.
  set("retention.requests_days", 7);
  request(a, "2026-11-10T15:00Z");
  expect(data("last-month").reliability).toMatchObject({ requests: 0, errors: 0, countedFrom: ms("2026-12-12T18:00Z") });
});

test("time offline counts overlapping service and model outages once, and an open one to now", () => {
  const { ledger } = t.sharing;
  const outage = (kind: "service" | "model", from: string, to: string | null) => {
    ledger.open(kind, ms(from));
    if (to !== null) ledger.close(kind, ms(to));
  };
  outage("service", "2026-12-01T05:00Z", "2026-12-01T07:00Z"); // an hour in each month
  outage("service", "2026-12-10T10:00Z", "2026-12-10T12:00Z");
  outage("model", "2026-12-10T11:00Z", "2026-12-10T13:00Z");
  outage("model", "2026-12-19T17:30Z", null);
  expect(data().reliability.offlineMs).toBe(4.5 * HOUR);
  expect(data("last-month").reliability.offlineMs).toBe(HOUR);
});

test("Review Focus 7: an empty service gives zeros, nulls and empty lists, and throws nothing", () => {
  // At noon, and in the first instant of a month, when this month has no length yet.
  for (const start of ["2026-12-19T18:00Z", "2026-12-01T06:00Z"]) {
    t.cleanup();
    t = createSharingTestContext({ start: ms(start) });
    set("dashboard.price_per_million_tokens", 2);
    set("dashboard.price_per_kwh", 0.2);
    for (const period of DASHBOARD_PERIODS) {
      const d = data(period);
      expect(d).toMatchObject({
        // No account yet, so nothing is recorded before now.
        recordsFrom: d.period.from < d.now ? d.now : null,
        use: { people: 0, heldMs: 0, before: null },
        current: null,
        next: null,
        week: { next: null, turns: [] },
        byPerson: [],
        byProject: [],
        enough: { waits: 0, medianMs: null, longestMs: null, hours: Array(24).fill(0), noShows: 0 },
        worth: { tokens: 0, serviceCost: 0, kwh: 0, coveredPct: 0, electricityCost: 0 },
        reliability: { requests: 0, errors: 0, offlineMs: 0 },
      });
      expect(d.use.weeks.length).toBeGreaterThan(0);
      expect(d.use.weeks.every((w) => w.heldMs === 0 && w.people === 0)).toBe(true);
    }
  }
});

test("Review Focus 7: a period that starts before the records says from when they exist", () => {
  expect(data("365d").recordsFrom).toBeNull();
  setUp("2026-12-19T18:00Z", "2026-12-09T15:00Z");
  expect(data().recordsFrom).toBe(ms("2026-12-09T15:00Z"));
  setUp("2026-12-19T18:00Z", "2026-12-01T06:00Z");
  expect(data().recordsFrom).toBeNull();
  set("retention.turns_days", 10);
  expect(data().recordsFrom).toBe(ms("2026-12-09T18:00Z"));
});

test("the machine's hours count people who overlap once, in the period, its weeks and the period before", () => {
  const people = [a, b, t.user("Person C").user.id, t.user("Person D").user.id];
  t.ctx.db.run("UPDATE users SET created_at = 0");
  // Across Sunday midnight, 12 hours on each side.
  for (const id of people) turn(id, "2026-12-13T18:00Z", "2026-12-14T18:00Z");
  for (const id of [a, b]) turn(id, "2026-11-20T15:00Z", "2026-11-20T18:00Z");
  const d = data();
  expect(d.use).toMatchObject({ people: 4, heldMs: DAY, before: { heldMs: 3 * HOUR } });
  expect(d.use.weeks.slice(-2).map((w) => [w.heldMs, w.people])).toEqual([[12 * HOUR, 4], [12 * HOUR, 4]]);
  expect(d.enough.hours).toEqual(Array(24).fill(HOUR));
  expect(d.byPerson.map((p) => p.heldMs)).toEqual([DAY, DAY, DAY, DAY]);
});

test("everyone with an open turn is listed with their projects, the longest first", () => {
  turn(b, "2026-12-19T15:00Z", null);
  const later = turn(a, "2026-12-19T16:00Z", null);
  request(a, "2026-12-19T16:10Z", { turnId: later, projectId: robot });
  set("machine.capacity", 4);
  // It reads the open turns when it is created.
  t.ctx.turns = createTurnEngine({ db: t.ctx.db, clock: t.clock, rules: [] });
  const d = data("last-month");
  expect(d.capacity).toBe(4);
  expect(d.current).toEqual({ name: "Person B", since: ms("2026-12-19T15:00Z"), projects: [] });
  expect(d.alsoCurrent).toEqual([{ name: "Person A", since: ms("2026-12-19T16:00Z"), projects: ["Robot arm"] }]);
});
