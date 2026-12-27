import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AdminUsageResponse } from "@irl/shared";
import { disableUser } from "../../src/identity/users";
import { createProject, updateProject } from "../../src/records/projects";
import { recordRequest, type RequestRecord } from "../../src/records/requests";
import { REMOVED_NAME } from "../../src/records/retention";
import type { BookingState } from "../../src/scheduler/bookings";
import type { TurnEndReason, TurnKind } from "../../src/scheduler/types";
import { heldTime, usageBetween, usageStats, usageWindow } from "../../src/stats/usage";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ms = (iso: string) => Date.parse(iso);

let t: SharingTestContext;
let a: number;
let b: number;
/** A context whose clock starts at `start`, with Person A and Person B. */
function setUp(opts: Parameters<typeof createSharingTestContext>[0] = {}) {
  t?.cleanup();
  t = createSharingTestContext(opts);
  a = t.user("Person A").user.id;
  b = t.user("Person B").user.id;
}
beforeEach(() => setUp()); // 2026-12-01T15:00Z, America/Chicago
afterEach(() => t.cleanup());

function turn(userId: number, start: string, end: string | null, o: { kind?: TurnKind; reason?: TurnEndReason; queuedAt?: number } = {}) {
  t.ctx.db.run(
    "INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason, queued_at) VALUES (?, ?, ?, ?, ?, ?)",
    userId,
    o.kind ?? "walk_up",
    ms(start),
    end === null ? null : ms(end),
    end === null ? null : (o.reason ?? "released"),
    o.queuedAt ?? null,
  );
}

function booking(userId: number, start: string, end: string, state: BookingState, o: { started?: string; ended?: string; projectId?: number } = {}) {
  t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at, started_at, ended_at, project_id) VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
    userId,
    ms(start),
    ms(end),
    state,
    o.started ? ms(o.started) : null,
    o.ended ? ms(o.ended) : null,
    o.projectId ?? null,
  );
}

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

const person = (u: Pick<AdminUsageResponse, "people">, id: number) => u.people.find((p) => p.user_id === id);
const hours = (values: Record<number, number>) => Array.from({ length: 24 }, (_, h) => values[h] ?? 0);

test("the window is the last N lab-local days ending now", () => {
  expect(usageWindow(t.ctx, 7)).toEqual({ from: ms("2026-11-25T06:00Z"), to: ms("2026-12-01T15:00Z") });
  expect(usageStats(t.ctx, 7)).toMatchObject({ days: 7, from: "2026-11-25T06:00:00.000Z", to: "2026-12-01T15:00:00.000Z", time_zone: "America/Chicago" });
  // 03:00Z is still the evening before in the lab.
  setUp({ start: ms("2026-12-01T03:00Z") });
  expect(usageWindow(t.ctx, 7).from).toBe(ms("2026-11-24T06:00Z"));
});

test("Review Focus 4: a window across the 2026-11-01 change starts at that day's local midnight", () => {
  setUp({ start: ms("2026-11-03T15:00Z") });
  expect(usageWindow(t.ctx, 7).from).toBe(ms("2026-10-28T05:00Z"));
});

test("held hours per person are the overlap of each turn with the window, and an open turn counts to now", () => {
  turn(a, "2026-11-25T05:00Z", "2026-11-25T07:00Z"); // one hour before the window, one inside
  turn(a, "2026-11-24T20:00Z", "2026-11-25T06:00Z"); // ends as the window starts
  turn(a, "2026-11-30T15:00Z", "2026-11-30T15:30Z", { kind: "booked" });
  turn(b, "2026-12-01T12:00Z", null);
  const u = usageStats(t.ctx, 7);
  // Highest first. A turn counts as a turn only where it started.
  expect(u.people.map((p) => [p.display_name, p.held_ms, p.turns, p.walk_up_turns, p.booked_turns])).toEqual([
    ["Person B", 3 * HOUR, 1, 1, 0],
    ["Person A", 1.5 * HOUR, 1, 0, 1],
  ]);
  expect(u.totals).toMatchObject({ held_ms: 4.5 * HOUR, turns: 2, walk_up_turns: 1, booked_turns: 1 });
  const { from, to } = usageWindow(t.ctx, 7);
  expect(heldTime(t.ctx, from, to)).toEqual(new Map([[a, 1.5 * HOUR], [b, 3 * HOUR]]));
});

test("booked hours count bookings that started in the window, cancelled ones excluded, and used hours run from started_at to ended_at", () => {
  booking(a, "2026-11-26T15:00Z", "2026-11-26T17:00Z", "no_show", { ended: "2026-11-26T15:10Z" });
  booking(a, "2026-11-27T15:00Z", "2026-11-27T17:00Z", "completed", { started: "2026-11-27T15:05Z", ended: "2026-11-27T17:00:30Z" }); // closed late: used to its end
  booking(a, "2026-11-28T15:00Z", "2026-11-28T17:00Z", "released", { started: "2026-11-28T15:00Z", ended: "2026-11-28T15:30Z" });
  booking(a, "2026-11-29T15:00Z", "2026-11-29T17:00Z", "cancelled", { started: "2026-11-29T15:00Z", ended: "2026-11-29T16:00Z" });
  booking(a, "2026-11-25T05:30Z", "2026-11-25T07:00Z", "completed", { started: "2026-11-25T05:30Z", ended: "2026-11-25T07:00Z" }); // started before the window
  booking(b, "2026-12-01T14:00Z", "2026-12-01T18:00Z", "active", { started: "2026-12-01T14:10Z" });
  booking(b, "2026-12-01T14:59Z", "2026-12-01T16:00Z", "scheduled");
  const u = usageStats(t.ctx, 7);
  expect(person(u, a)).toMatchObject({ booked_ms: 6 * HOUR, used_ms: 115 * MIN + 30 * MIN });
  expect(person(u, b)).toMatchObject({ booked_ms: 4 * HOUR, used_ms: 50 * MIN });
  expect(u.totals).toMatchObject({ booked_ms: 10 * HOUR, used_ms: 195 * MIN });
});

test("a no-show counts once and uses nothing", () => {
  booking(a, "2026-11-26T15:00Z", "2026-11-26T17:00Z", "no_show", { ended: "2026-11-26T15:10Z" });
  booking(a, "2026-11-24T15:00Z", "2026-11-24T17:00Z", "no_show", { ended: "2026-11-24T15:10Z" }); // before the window
  expect(usageStats(t.ctx, 7).people).toEqual([
    {
      user_id: a, display_name: "Person A", held_ms: 0, turns: 0, walk_up_turns: 0, booked_turns: 0, booked_ms: 2 * HOUR, used_ms: 0,
      no_shows: 1, quiet_releases: 0, requests: 0, busy_ms: 0, prompt_tokens: 0, completion_tokens: 0,
    },
  ]);
});

test("quiet releases count walk_up_quiet, booked_quiet and booked_quiet_final", () => {
  turn(a, "2026-11-25T05:00Z", "2026-11-25T06:00Z", { reason: "walk_up_quiet" }); // started before the window, ended in it
  turn(a, "2026-11-26T15:00Z", "2026-11-26T16:00Z", { reason: "booked_quiet" });
  turn(b, "2026-11-26T17:00Z", "2026-11-26T18:00Z", { reason: "booked_quiet_final" });
  turn(b, "2026-11-26T19:00Z", "2026-11-26T20:00Z", { reason: "released" });
  turn(b, "2026-11-26T21:00Z", "2026-11-26T22:00Z", { reason: "admin_ended" });
  turn(b, "2026-11-25T04:00Z", "2026-11-25T05:00Z", { reason: "walk_up_quiet" }); // ended before the window
  const u = usageStats(t.ctx, 7);
  expect([person(u, a)!.quiet_releases, person(u, b)!.quiet_releases, u.totals.quiet_releases]).toEqual([2, 1, 3]);
});

test("queue waits run from queued_at to the turn's start, with the median and the longest", () => {
  const waited = (day: number, minutes: number) => {
    const start = `2026-11-${day}T15:00:00Z`;
    turn(a, start, `2026-11-${day}T15:10:00Z`, { queuedAt: ms(start) - minutes * MIN });
  };
  expect(usageStats(t.ctx, 7).queue).toEqual({ waits: 0, median_ms: null, longest_ms: null });
  waited(26, 30);
  waited(27, 2);
  waited(28, 9);
  turn(b, "2026-11-28T18:00Z", "2026-11-28T18:10Z"); // did not queue
  waited(24, 600); // before the window
  expect(usageStats(t.ctx, 7).queue).toEqual({ waits: 3, median_ms: 9 * MIN, longest_ms: 30 * MIN });
  waited(29, 4);
  expect(usageStats(t.ctx, 7).queue).toEqual({ waits: 4, median_ms: 6.5 * MIN, longest_ms: 30 * MIN });
  // Middle waits of 5 minutes and 5 minutes 1 ms: the mean is rounded to whole milliseconds.
  turn(b, "2026-11-30T15:00Z", "2026-11-30T15:10Z", { queuedAt: ms("2026-11-30T14:55Z") });
  turn(b, "2026-11-30T16:00Z", "2026-11-30T16:10Z", { queuedAt: ms("2026-11-30T15:55Z") - 1 });
  expect(usageStats(t.ctx, 7).queue).toEqual({ waits: 6, median_ms: 5 * MIN + 1, longest_ms: 30 * MIN });
});

test("busiest hours add held time to lab-local hours", () => {
  turn(a, "2026-11-30T20:30Z", "2026-11-30T22:15Z"); // 14:30 to 16:15 in the lab
  turn(b, "2026-11-29T20:50:10Z", "2026-11-29T20:50:40Z");
  expect(usageStats(t.ctx, 7).hours).toEqual(hours({ 14: 30 * MIN + 30_000, 15: 60 * MIN, 16: 15 * MIN }));
});

test("busiest hours are right in a zone whose offset is not a whole hour", () => {
  setUp({ config: { lab_time_zone: "Asia/Kolkata" } });
  turn(a, "2026-11-30T00:00Z", "2026-11-30T01:00Z"); // 5:30 to 6:30 AM
  expect(usageStats(t.ctx, 7).hours).toEqual(hours({ 5: 30 * MIN, 6: 30 * MIN }));
});

test("Review Focus 4: a turn across the 2026-11-01 daylight saving change lands in the right local hours", () => {
  // 1:30 to 2:00 AM CDT, then 1:00 to 2:30 AM CST.
  turn(a, "2026-11-01T06:30Z", "2026-11-01T08:30Z");
  const u = usageStats(t.ctx, 90);
  expect(u.hours).toEqual(hours({ 1: 90 * MIN, 2: 30 * MIN }));
  expect(u.totals.held_ms).toBe(2 * HOUR);
});

test("per project: machine time and tokens from the daily project totals, booked hours from bookings, and the rest as No project", () => {
  const p1 = createProject(t.ctx, "Project 1", { kind: "setup" }).id;
  const p2 = createProject(t.ctx, "Project 2", { kind: "setup" }).id;
  createProject(t.ctx, "Unused", { kind: "setup" });
  request(a, "2026-11-30T15:00Z", { projectId: p2, busyMs: 4000 });
  request(b, "2026-11-30T16:00Z", { projectId: p2, busyMs: 3000, promptTokens: 100, completionTokens: 50 });
  request(a, "2026-11-30T17:00Z", { busyMs: 2000, promptTokens: 7, completionTokens: 3 });
  request(a, "2026-11-25T05:59Z", { projectId: p1, busyMs: 9000 }); // the day before the window
  booking(a, "2026-11-26T15:00Z", "2026-11-26T17:00Z", "completed", { started: "2026-11-26T15:00Z", ended: "2026-11-26T17:00Z", projectId: p1 });
  booking(a, "2026-11-27T15:00Z", "2026-11-27T17:00Z", "cancelled", { projectId: p1 });
  booking(b, "2026-11-28T15:00Z", "2026-11-28T16:00Z", "no_show");
  updateProject(t.ctx, p1, { active: false }, { kind: "setup" });
  const u = usageStats(t.ctx, 7);
  expect(u.projects).toEqual([
    { project_id: p2, name: "Project 2", booked_ms: 0, requests: 2, busy_ms: 7000, prompt_tokens: 110, completion_tokens: 55 },
    { project_id: p1, name: "Project 1", booked_ms: 2 * HOUR, requests: 0, busy_ms: 0, prompt_tokens: 0, completion_tokens: 0 },
    { project_id: null, name: null, booked_ms: HOUR, requests: 1, busy_ms: 2000, prompt_tokens: 7, completion_tokens: 3 },
  ]);
  expect(person(u, a)).toMatchObject({ requests: 2, busy_ms: 6000, prompt_tokens: 17, completion_tokens: 8 });
  expect(u.totals).toMatchObject({ requests: 3, busy_ms: 9000, prompt_tokens: 117, completion_tokens: 58 });
});

test("with nothing to count there is no person and no project row, and a person with only refused requests is left out", () => {
  request(a, "2026-11-30T15:00Z", { outcome: "refused", busyMs: 0, promptTokens: null, completionTokens: null });
  const u = usageStats(t.ctx, 365);
  expect([u.people, u.projects, u.hours]).toEqual([[], [], hours({})]);
  expect(Object.values(u.totals).every((v) => v === 0)).toBe(true);
});

test("a disabled person still counts, under the name the service now holds", () => {
  turn(a, "2026-11-30T15:00Z", "2026-11-30T16:00Z");
  disableUser(t.ctx, a, { kind: "setup" });
  expect(usageStats(t.ctx, 7).people.map((p) => p.display_name)).toEqual(["Person A"]);
  t.ctx.db.run("UPDATE users SET display_name = ? WHERE id = ?", REMOVED_NAME, a);
  expect(usageStats(t.ctx, 7).people.map((p) => p.display_name)).toEqual([REMOVED_NAME]);
});

test("a span that ends in the past counts only what fell inside it", () => {
  const from = ms("2026-11-16T06:00Z");
  const to = from + 7 * DAY;
  turn(a, "2026-11-23T05:00Z", "2026-11-23T08:00Z", { reason: "walk_up_quiet" }); // one hour inside, and it ended outside
  turn(b, "2026-11-23T06:00Z", "2026-11-23T07:00Z"); // starts as the span ends
  booking(b, "2026-11-23T06:00Z", "2026-11-23T07:00Z", "no_show");
  request(a, "2026-11-23T05:30Z");
  request(a, "2026-11-23T06:00Z");
  const u = usageBetween(t.ctx, from, to);
  expect(u.people).toHaveLength(1);
  expect(person(u, a)).toMatchObject({ held_ms: HOUR, turns: 1, quiet_releases: 0, requests: 1 });
  expect(u.hours).toEqual(hours({ 23: HOUR }));
  // A turn that starts exactly at the span's start is in it.
  turn(b, "2026-11-16T06:00Z", "2026-11-16T07:00Z");
  expect(person(usageBetween(t.ctx, from, to), b)).toMatchObject({ held_ms: HOUR, turns: 1 });
  // An open booking is used up to the end of the span, and not at all when its person came after it.
  booking(b, "2026-11-23T05:00Z", "2026-11-23T08:00Z", "active", { started: "2026-11-23T05:10Z" });
  booking(a, "2026-11-23T05:45Z", "2026-11-23T08:45Z", "active", { started: "2026-11-23T06:05Z" });
  const open = usageBetween(t.ctx, from, to);
  expect([person(open, b)!.used_ms, person(open, a)!.used_ms]).toEqual([50 * MIN, 0]);
  // An open turn counts to the end of the span, and an empty span holds nothing.
  turn(b, "2026-11-23T05:30Z", null);
  expect(heldTime(t.ctx, from, to).get(b)).toBe(HOUR + 30 * MIN);
  expect(usageBetween(t.ctx, from, from)).toMatchObject({ people: [], projects: [], hours: hours({}) });
});

test("the hours of random turns and outages add up to the held time, and an outage counts in none", () => {
  let seed = 11;
  const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const { ledger } = t.sharing;
  const start = ms("2026-11-20T06:00:00Z");
  const outages: Array<[number, number]> = [];
  for (let i = 0; i < 60; i++) {
    const s = start + below(8 * DAY);
    outages.push([s, s + below(i % 5 === 0 ? 3 * HOUR : 20 * MIN)]);
    ledger.open("model", outages[i]![0]);
    ledger.close("model", outages[i]![1]);
  }
  const expected = new Array<number>(24).fill(0);
  let at = start;
  for (let i = 0; i < 60; i++) {
    const from = at + below(2 * HOUR);
    at = from + below(3 * HOUR);
    turn(a, new Date(from).toISOString(), new Date(at).toISOString());
    // The time of each turn between two events lies in one lab hour (UTC-6), and is either paused or not.
    const cuts = [from, at, ...outages.flat(), ...Array.from({ length: 24 * 14 }, (_, h) => start + h * HOUR)].filter((x) => x >= from && x <= at).sort((x, y) => x - y);
    for (let c = 1; c < cuts.length; c++) {
      const [s, e] = [cuts[c - 1]!, cuts[c]!];
      if (!outages.some(([os, oe]) => os <= s && e <= oe)) expected[new Date(s - 6 * HOUR).getUTCHours()]! += e - s;
    }
  }
  const figures = usageBetween(t.ctx, start, at);
  expect(figures.hours).toEqual(expected);
  expect(figures.totals.held_ms).toBe(expected.reduce((x, y) => x + y, 0));
});

test("PA-452: a queue wait is never negative, even when the clock was set back while the person waited", () => {
  turn(a, "2026-11-28T15:00:00Z", "2026-11-28T15:10:00Z", { queuedAt: ms("2026-11-28T16:00:00Z") });
  expect(usageStats(t.ctx, 7).queue).toEqual({ waits: 1, median_ms: 0, longest_ms: 0 });
});

test("four people for the same 24 hours are 24 machine hours and 96 person-hours", () => {
  const people = [a, b, t.user("Person C").user.id, t.user("Person D").user.id];
  for (const id of people) turn(id, "2026-11-28T06:00Z", "2026-11-29T06:00Z");
  const u = usageStats(t.ctx, 7);
  expect(u.people.map((p) => p.held_ms)).toEqual([DAY, DAY, DAY, DAY]);
  expect(u.totals.held_ms).toBe(DAY);
  expect(u.hours).toEqual(Array(24).fill(HOUR));
});

test("turns that overlap in part count once for the machine, less an outage, and in full for each person", () => {
  turn(a, "2026-11-28T15:00Z", "2026-11-28T18:00Z"); // 9 AM to noon in the lab
  turn(b, "2026-11-28T16:00Z", "2026-11-28T17:00Z"); // within it
  turn(b, "2026-11-28T17:30Z", "2026-11-28T19:00Z"); // past its end
  turn(b, "2026-11-28T21:00Z", "2026-11-28T21:30Z"); // apart
  t.sharing.ledger.record("model", ms("2026-11-28T16:30Z"), ms("2026-11-28T17:00Z"));
  const u = usageStats(t.ctx, 7);
  expect([person(u, a)!.held_ms, person(u, b)!.held_ms]).toEqual([2.5 * HOUR, 2.5 * HOUR]);
  expect(u.totals.held_ms).toBe(4 * HOUR);
  expect(u.hours).toEqual(hours({ 9: HOUR, 10: 30 * MIN, 11: HOUR, 12: HOUR, 15: 30 * MIN }));
});

test("time that people booked and used, and machine time, add up over people who overlap", () => {
  for (const id of [a, b]) {
    booking(id, "2026-11-28T15:00Z", "2026-11-28T17:00Z", "completed", { started: "2026-11-28T15:00Z", ended: "2026-11-28T17:00Z" });
    request(id, "2026-11-28T15:10Z", { busyMs: 5000 });
  }
  expect(usageStats(t.ctx, 7).totals).toMatchObject({ booked_ms: 4 * HOUR, used_ms: 4 * HOUR, busy_ms: 10_000 });
});
