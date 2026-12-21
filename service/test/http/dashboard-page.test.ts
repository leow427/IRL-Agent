import { afterEach, beforeEach, expect, test } from "bun:test";
import { PAGE_JS, STYLE_CSS } from "../../src/dashboard/assets";
import { dashboardPage } from "../../src/dashboard/page";
import { createViewer } from "../../src/identity/viewers";
import { createProject } from "../../src/records/projects";
import { recordRequest, type RequestRecord } from "../../src/records/requests";
import type { SettingKey } from "../../src/settings";
import { DASHBOARD_PERIODS, dashboardData, type DashboardData } from "../../src/stats/dashboard";
import { insertSample } from "../../src/telemetry/samples";
import { call, TEST_ENGINE_READING } from "../support/harness";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ms = (iso: string) => Date.parse(iso);
const setup = { kind: "setup" } as const;
const HOSTILE = `<script>alert(1)</script>" onload="x &amp; '\u2069\u202e`;
const HOSTILE_TEXT = "<bdi>&lt;script&gt;alert(1)&lt;/script&gt;&quot; onload=&quot;x &amp;amp; &#39;</bdi>";

let t: SharingTestContext;
let cookie: string;

/** A browser signed in as a viewer, on a service whose clock starts at `start`. */
async function setUp(start: string, viewer = "Viewer") {
  t?.cleanup();
  t = createSharingTestContext({ start: ms(start) });
  await signIn(viewer);
}
async function signIn(viewer: string) {
  const { token } = createViewer(t.ctx, viewer, setup);
  const res = await call(t.app, "POST", `/dashboard/open/${token}`, { headers: { "sec-fetch-site": "same-origin" } });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
}
beforeEach(() => setUp("2026-12-19T18:00Z")); // a Saturday at noon in the lab, America/Chicago
afterEach(() => t.cleanup());

const person = (name: string, since = "2020-01-01T00:00Z") => {
  const { id } = t.user(name).user;
  t.ctx.db.run("UPDATE users SET created_at = ? WHERE id = ?", ms(since), id);
  return id;
};
const set = (key: SettingKey, value: unknown) => t.ctx.settings.set(key, value, setup);
const turn = (userId: number, start: string, end: string | null): number =>
  t.ctx.db.run(
    "INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason) VALUES (?, 'walk_up', ?, ?, ?)",
    userId,
    ms(start),
    end === null ? null : ms(end),
    end === null ? null : "released",
  ).lastInsertRowid;
const request = (userId: number, at: string, r: Partial<RequestRecord> = {}) =>
  recordRequest(t.ctx, {
    userId, turnId: null, startedAt: ms(at), durationMs: HOUR, busyMs: HOUR, ttftMs: null, promptTokens: 10, completionTokens: 5,
    stream: true, outcome: "ok", errorCode: null, httpStatus: 200, clientVersion: null, projectId: null, ...r,
  }); // prettier-ignore

async function get(query = ""): Promise<string> {
  const res = await call(t.app, "GET", `/dashboard${query}`, { headers: { cookie } });
  expect(res.status).toBe(200);
  return res.text();
}
/** What a reader sees, on one line. */
const textOf = (html: string) =>
  html
    .replace(/<svg.*?<\/svg>/gs, " ")
    .replace(/<\/?(bdi|b|strong|span)[^>]*>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,])/g, "$1")
    .trim();
/** The page's text for these figures, over those of a service with little use. */
async function text(change: (d: DashboardData) => void = () => {}): Promise<string> {
  const d = dashboardData(t.ctx, { period: "this-month", week: null });
  d.recordsFrom = null;
  change(d);
  return textOf(String(await dashboardPage(d)));
}
const use = (people: number, hours: number, before: number | null = null, days = 19) => (d: DashboardData) => {
  d.use = { ...d.use, people, heldMs: hours * HOUR, before: before === null ? null : { heldMs: before * HOUR, days } };
};

test("each period shows its sections in order, with the current one marked", async () => {
  const a = person("Person A");
  for (const day of ["2026-11-10", "2026-12-10"]) turn(a, `${day}T15:00Z`, `${day}T18:00Z`);
  for (const [query, label] of [["", "This month"], ["?period=this-month", "This month"], ["?period=last-month", "Last month"], ["?period=90d", "Last 90 days"], ["?period=365d", "Last year"]] as const) {
    const html = await get(query);
    expect([...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1])).toEqual([
      "Is it being used?",
      "Who, when and for what?",
      "Is one machine enough?",
      "Is it worth it?",
      "Does it work?",
    ]);
    expect([...html.matchAll(/<a href="([^"]*)" aria-current="page">(.*?)<\/a>/g)].map((m) => m[2])).toEqual([label]);
    expect([...html.matchAll(/<a href="\/dashboard\?period=([^"&]*)"/g)].map((m) => m[1])).toEqual([...DASHBOARD_PERIODS]);
    expect(html).toContain('<button type="button" id="print" hidden>Print</button>');
    expect(textOf(html)).toContain("Signed in as Viewer.");
  }
});

test("an unknown period or week shows the default, and is not repeated in the page", async () => {
  const normal = await get();
  for (const bad of ["MARKER", "%22%3E%3Cscript%3EMARKER", "constructor", "2026-13-45", "MARKER&period=90d&week=x"]) {
    if (!bad.includes("&")) expect(await get(`?period=${bad}`)).toBe(normal);
    expect(await get(`?period=this-month&week=${bad}`)).toBe(normal);
  }
});

test("the top sentence reads correctly for one person, no one, more, less and the same use", async () => {
  const cases: Array<[(d: DashboardData) => void, string]> = [
    [use(9, 64, 41), "9 people used the machine for 64 hours this month, up from 41 in the 19 days before."],
    [use(1, 1, 41), "1 person used the machine for 1 hour this month, down from 41 in the 19 days before."],
    [use(2, 9.5, 9.51, 1), "2 people used the machine for 9.5 hours this month, the same as in the day before."],
    [use(2, 3.25, 0), "2 people used the machine for 3.3 hours this month, up from none in the 19 days before."],
    [use(2, 30), "2 people used the machine for 30 hours this month."],
    [use(1, 0.01), "1 person used the machine for under 0.1 hours this month."],
    [use(0, 0, 41), "Nobody used the machine this month."],
  ];
  for (const [change, sentence] of cases) expect(await text(change)).toContain(`${sentence} December 1 - 19, 2026. Times are in the lab's time zone.`);
  for (const [id, words] of [["last-month", "last month"], ["90d", "in the last 90 days"], ["365d", "in the last year"]] as const) {
    const period = (d: DashboardData) => void (d.period.id = id);
    expect(await text((d) => (use(3, 12)(d), period(d)))).toContain(`3 people used the machine for 12 hours ${words}.`);
    expect(await text(period)).toContain(`Nobody used the machine ${words}.`);
  }
});

test("the lines for now and next name the day only when it is not today", async () => {
  expect(await text()).toContain("Now: nobody is using the machine. Next: nothing is booked.");
  const full = await text((d) => {
    d.current = { name: "Person A", since: ms("2026-12-19T16:05Z"), projects: ["Robot arm", "Laser"] };
    d.next = { name: "Person B", startAt: ms("2026-12-19T21:00Z"), project: "Guide" };
  });
  expect(full).toContain("Now: Person A since 10:05 AM, Robot arm, Laser Next: Person B, 3:00 PM, Guide");
  const other = await text((d) => {
    d.current = { name: "Person A", since: ms("2026-12-19T05:59Z"), projects: [] };
    d.next = { name: "Person B", startAt: ms("2027-01-01T21:00Z"), project: null };
  });
  expect(other).toContain("Now: Person A since Fri, Dec 18, 11:59 PM Next: Person B, Fri, Jan 1, 2027, 3:00 PM ");
});

test("the turns of the week stand under the day they started, with their end and purpose", async () => {
  const [a, b] = [person("Person A"), person("Person B")];
  const robot = createProject(t.ctx, "Robot arm", setup).id;
  const laser = createProject(t.ctx, "Laser cutter guide", setup).id;
  const first = turn(a, "2026-12-14T16:05Z", "2026-12-14T18:40Z");
  request(a, "2026-12-14T16:10Z", { turnId: first, projectId: robot });
  request(a, "2026-12-14T16:20Z", { turnId: first, projectId: laser, busyMs: 10 });
  request(b, "2026-12-15T05:40Z", { turnId: turn(b, "2026-12-15T05:30Z", "2026-12-15T07:05Z") }); // across midnight
  turn(a, "2026-12-15T15:00Z", "2026-12-15T16:00Z");
  turn(b, "2026-12-19T17:00Z", null);
  const page = textOf(await get());
  expect(page).toContain(
    "Week of Dec 14 - 19 Week before Mon, Dec 14 10:05 AM - 12:40 PM Person A Robot arm, Laser cutter guide 11:30 PM - 1:05 AM Tue, Dec 15 Person B No project given " +
      "Tue, Dec 15 9:00 AM - 10:00 AM Person A Not used Sat, Dec 19 11:00 AM - now Person B ",
  );
  // The week's list stands above totals of the whole period, so their headings name it.
  expect(page).toContain("Hours by person this month Person Hours Person A 3.6 Person B 2.6 Machine time by project this month Project Hours Robot arm 1.0 Laser cutter guide under 0.1 No project given 1.0 Machine time counts only while");
  expect(textOf(await get("?period=last-month"))).toContain("Week of Nov 30 Week before No one used the machine in this week.");
});

test("a week that only holds the end of an earlier turn is not called unused", async () => {
  turn(person("Person A"), "2026-12-14T05:00Z", "2026-12-14T08:00Z"); // Sunday 11 PM to Monday 2 AM
  expect(textOf(await get())).toContain("Week of Dec 14 - 19 Week before No one started in this week. Someone who started earlier still had the machine.");
});

test("the week links page through the period without a script", async () => {
  turn(person("Person A"), "2026-11-03T15:00Z", "2026-11-03T16:00Z");
  const link = (html: string, label: string) => html.match(new RegExp(`<a href="([^"]*)">${label}</a>`))?.[1]?.replaceAll("&amp;", "&") ?? null;
  const titles: string[] = [];
  let href: string | null = "?period=last-month";
  let last = "";
  // Bounded, so a link that leads nowhere fails the test.
  for (let i = 0; href !== null && i < 10; i++) {
    last = await get(href.replace("/dashboard", "").replace("#week", ""));
    titles.push(last.match(/<h3 id="week">(.*?)<\/h3>/)![1]!);
    href = link(last, "Week before");
  }
  expect(titles).toEqual(["Week of Nov 30", "Week of Nov 23 - 29", "Week of Nov 16 - 22", "Week of Nov 9 - 15", "Week of Nov 2 - 8", "Week of Nov 1"]);
  expect(link(last, "Week after")).toBe("/dashboard?period=last-month&week=2026-11-02#week");
  expect(link(await get("?period=last-month"), "Week after")).toBeNull();
});

test("names and projects with markup, quotes or direction marks stay text", async () => {
  await signIn(HOSTILE);
  const a = person(HOSTILE);
  const project = createProject(t.ctx, HOSTILE, setup).id;
  const id = turn(a, "2026-12-19T16:00Z", null);
  request(a, "2026-12-19T16:10Z", { turnId: id, projectId: project });
  const { id: booking } = seedBooking(t, a, ms("2026-12-19T21:00Z"), ms("2026-12-19T22:00Z"));
  t.ctx.db.run("UPDATE bookings SET project_id = ? WHERE id = ?", project, booking);
  const d = dashboardData(t.ctx, { period: "this-month", week: null });
  d.current = { name: HOSTILE, since: d.now, projects: [HOSTILE] };
  for (const html of [await get(), String(await dashboardPage(d))]) {
    // Each name in its own <bdi>: next and its project, the turn and its project, the totals by person and by project.
    expect(html.split(HOSTILE_TEXT).length - 1).toBeGreaterThanOrEqual(7);
    const rest = html.replaceAll(HOSTILE_TEXT, "");
    expect(rest).not.toMatch(/alert|onload|[\u202a-\u202e\u2066-\u2069]/);
  }
});

test("the page holds no student ID, device, profile, security event or request detail", async () => {
  const { user, device } = t.user("Person A");
  const { db } = t.ctx;
  db.run("UPDATE devices SET name = 'MARKER-device' WHERE id = ?", device.id);
  db.run("INSERT INTO profiles (user_id, body, updated_at, updated_by_kind) VALUES (?, 'MARKER-profile', 0, 'self')", user.id);
  db.run("INSERT INTO security_events (at, type, user_id, details) VALUES (?, 'MARKER-type', ?, '{\"x\":\"MARKER-event\"}')", t.clock.now(), user.id);
  const id = turn(user.id, "2026-12-14T16:00Z", "2026-12-14T18:00Z");
  request(user.id, "2026-12-14T16:10Z", { turnId: id, outcome: "error", errorCode: "stalled", clientVersion: "MARKER-version" });
  const hash = db.get<Record<string, unknown>>("SELECT * FROM users WHERE id = ?", user.id)!;
  for (const period of DASHBOARD_PERIODS) {
    const html = await get(`?period=${period}`);
    if (period !== "last-month") expect(html).toContain("Person A");
    expect(html).not.toMatch(/MARKER|0000000|macos|stalled/i);
    for (const v of Object.values(hash)) if (typeof v === "string" && v.length > 20) expect(html).not.toContain(v);
  }
});

test("waits and missed bookings read as sentences, and the busiest time names every hour that ties", async () => {
  const enough = (e: Partial<DashboardData["enough"]>) => text((d) => (use(2, 30)(d), void Object.assign(d.enough, e)));
  const hours = (...at: number[]) => Array.from({ length: 24 }, (_, h) => (at.includes(h) ? HOUR : 0));
  const MIN = 60_000;
  expect(await enough({ waits: 7, medianMs: 8 * MIN, longestMs: 95 * MIN, noShows: 3, hours: hours(14) })).toContain(
    "People waited in line 7 times before they got the machine. The typical wait was 8 minutes, and the longest was 1 hour 35 minutes. 3 bookings were missed: the person did not come. The busiest time of day was 2 PM to 3 PM.",
  );
  expect(await enough({ waits: 1, medianMs: MIN, longestMs: MIN, noShows: 1, hours: hours(0, 9, 10, 23) })).toContain(
    "Someone waited in line once before they got the machine, for 1 minute. 1 booking was missed: the person did not come. The busiest times of day were midnight to 1 AM, 9 AM to 11 AM and 11 PM to midnight.",
  );
  expect(await enough({ hours: hours(...Array(24).keys()) })).toContain(
    "Nobody who used the machine had to wait in line for it. No booking was missed. The machine was used equally at every hour of the day.",
  );
  expect(await text()).toContain("Nobody used the machine, so there are no waits to show. No booking was missed.");
});

test("an estimate says so, and a figure without a price is left out", async () => {
  const worth = (w: Partial<DashboardData["worth"]>) => text((d) => void (d.worth = { tokens: 12_430_000, serviceCost: null, kwh: 38.2, coveredPct: 100, electricityCost: null, ...w }));
  const NONE = "No prices are set. An admin can set them on the Settings screen.";
  const none = await worth({});
  expect(none).toContain(NONE);
  expect(none).not.toContain("about $");

  const service = await worth({ serviceCost: 37.29 });
  expect(service).toContain("The same work on a paid service: about $37 This is an estimate:");
  expect(service).toContain("12.4 million tokens");
  expect(service).not.toMatch(/Electricity|No prices/);

  const power = await worth({ electricityCost: 5.731, coveredPct: 94.99 });
  expect(power).toContain("Electricity of the graphics card: about $5.73 This is an estimate:");
  expect(power).toContain("It counts all day, whether the machine is used or not.");
  expect(power).toContain("Power was recorded for 94 percent of this period. The rest of the period is not in this amount.");
  expect(power).not.toMatch(/paid service|No prices/);
  expect(await worth({ electricityCost: 5, coveredPct: 95 })).not.toMatch(/Power was recorded|rest of the period/);
  expect(await worth({ electricityCost: 5, coveredPct: 0.2 })).toContain("Power was recorded for less than 1 percent of this period.");

  // A price of zero is a price, a tiny cost is not zero, and unknown energy is not free.
  expect(await worth({ serviceCost: 0, electricityCost: 0.001 })).toMatch(/paid service: about \$0\.00 .*graphics card: less than \$0\.01 /);
  const unknown = await worth({ electricityCost: 0, kwh: 0, coveredPct: 0 });
  expect(unknown).toContain("Electricity of the graphics card: No power readings in this period.");
  expect(unknown).not.toMatch(/\$|No prices/);
});

test("the failed share and the time offline are never a false zero", async () => {
  const reliability = (requests: number, errors: number, offlineMs = 0) => text((d) => void (d.reliability = { requests, errors, offlineMs, countedFrom: null }));
  expect(await reliability(4812, 29, 2 * HOUR)).toContain("0.6 percent of 4,812 requests failed. The machine was offline for 2 hours.");
  expect(await reliability(4812, 1, 1000)).toContain("Less than 0.1 percent of 4,812 requests failed. The machine was offline for less than a minute.");
  expect(await reliability(4812, 0)).toContain("0 percent of 4,812 requests failed. The machine was not offline.");
  expect(await reliability(1000, 999)).toContain("99.9 percent of 1,000 requests failed.");
  expect(await reliability(9999, 9998)).toContain("More than 99.9 percent of 9,999 requests failed.");
  expect(await reliability(3, 3)).toContain("100 percent of 3 requests failed.");
  expect(await reliability(1, 0)).toContain("The only request did not fail.");
  expect(await reliability(1, 1)).toContain("The only request failed.");
  expect(await reliability(0, 0, 27 * HOUR)).toContain("No requests in this period. The machine was offline for 1 day 3 hours.");
});

test("a longer period says which days the failed share covers", async () => {
  const a = person("Person A");
  request(a, "2026-12-14T15:00Z");
  request(a, "2026-12-14T15:01Z", { outcome: "error", errorCode: "stalled" });
  expect(textOf(await get("?period=90d"))).not.toContain("kept for a limited time");
  expect(textOf(await get("?period=365d"))).toContain("50 percent of 2 requests failed. Requests are kept for a limited time. This counts those since September 20, 2026.");
  // None of last month is left, which is not the same as none.
  set("retention.requests_days", 7);
  const last = textOf(await get("?period=last-month"));
  expect(last).toContain("Requests are kept for a limited time, and none from this period are left.");
  expect(last).not.toContain("No requests in this period");
  t.ctx.db.run("DELETE FROM requests");
  expect(textOf(await get())).toContain("No requests since December 12, 2026. Requests are kept for a limited time, so earlier ones are not counted.");
});

test("Review Focus 7: an empty service and a first day read as full sentences", async () => {
  for (const start of ["2026-12-19T18:00Z", "2026-12-01T06:00Z", "2026-12-01T06:00:01Z"]) {
    await setUp(start);
    for (const prices of [false, true]) {
      if (prices) for (const key of ["dashboard.price_per_million_tokens", "dashboard.price_per_kwh"] as const) set(key, 0.5);
      for (const period of DASHBOARD_PERIODS) {
        const html = await get(`?period=${period}`);
        expect(html).not.toMatch(/NaN|null|undefined|Infinity|Invalid|\[object|1970/);
        // In the first instant of a month, this month has no time yet that the records could miss.
        if (period !== "this-month" || start !== "2026-12-01T06:00Z") expect(html).toContain("Records begin on December");
      }
    }
    const last = textOf(await get("?period=last-month"));
    expect(last).toContain("There are no records of last month.");
    // Nothing recorded is not zero, in any section.
    expect(last).not.toMatch(/Nobody used|No one used|No booking was missed|not offline|about \$|No requests in this period/);
  }
  await setUp("2026-12-19T18:00Z");
  const now = textOf(await get());
  expect(now).toContain("There are no records of this month. December 1 - 19, 2026.");
  expect(now).toContain("Records begin on December 19, 2026.");

  // The first day, with one turn.
  await setUp("2026-12-01T20:00Z");
  turn(person("Person A", "2026-12-01T14:00Z"), "2026-12-01T15:00Z", "2026-12-01T16:00Z");
  expect(textOf(await get())).toContain("1 person used the machine for 1 hour this month. December 1, 2026.");
});

test("Review Focus 7: weeks from before the records are not shown as weeks without use", async () => {
  turn(person("Person A", "2026-12-09T15:00Z"), "2026-12-10T15:00Z", "2026-12-10T17:00Z");
  const html = await get("?period=365d");
  expect([...html.matchAll(/<th scope="row">([^<]*)<\/th><td>([^<]*)<\/td><td>/g)].map((m) => [m[1], m[2]])).toEqual([["Dec 7 - 13", "2.0"], ["Dec 14 - 19", "0.0"]]);
  // A turn kept longer than the shortest retention is still use.
  turn(person("Person B", "2026-12-09T15:00Z"), "2026-11-18T15:00Z", "2026-11-18T16:00Z");
  expect(await get("?period=365d")).toContain('<th scope="row">Nov 16 - 22</th><td>1.0</td><td>1</td>');
  expect(textOf(await get("?period=365d&week=2026-11-04"))).toContain("Week of Nov 2 - 8 Week before Week after There are no records of this week.");
  expect(textOf(html)).toContain("Records begin on December 9, 2026.");
});

test("both charts stand in their sections, and the weekly numbers are open for a few weeks and folded for many", async () => {
  turn(person("Person A"), "2026-02-10T15:00Z", "2026-02-10T18:00Z");
  turn(person("Person B"), "2026-12-10T15:00Z", "2026-12-10T17:00Z");
  for (const [period, open] of [["this-month", true], ["90d", true], ["365d", false]] as const) {
    const [, use, , enough] = (await get(`?period=${period}`)).split("<section>");
    expect(use).toContain('aria-label="Two bar charts by week. Most hours: ');
    expect(enough).toContain('aria-label="Bar chart of the hours of use by time of day. Highest: ');
    expect(use!.includes("<details open><summary>The numbers for each week</summary>")).toBe(open);
    expect(use!.includes("<details><summary>The numbers for each week</summary>")).toBe(!open);
  }
});

test("what is known of a period without records is still shown", async () => {
  const before = (change: (d: DashboardData) => void = () => {}) => text((d) => (void (d.recordsFrom = d.period.to + DAY), change(d)));
  expect(await before()).toContain("There are no records of this month.");
  // Turns kept longer than the shortest retention.
  const turns = await before(use(2, 30));
  expect(turns).toContain("2 people used the machine for 30 hours this month.");
  expect(turns).not.toContain("There are no records of this period");
  expect(await before((d) => void (d.reliability.offlineMs = 2 * HOUR))).toContain("The machine was offline for 2 hours.");
});

test("a week of another year says so in its heading, and the table's weeks fit without one", async () => {
  await setUp("2027-01-20T18:00Z");
  turn(person("Person A"), "2026-12-30T15:00Z", "2026-12-30T16:00Z");
  const html = await get("?period=90d&week=2026-12-28");
  expect(html).toContain('<h3 id="week">Week of Dec 28, 2026 - Jan 3, 2027</h3>');
  expect(html).toContain('<th scope="row">Dec 28 - Jan 3</th><td>1.0</td><td>1</td>');
  expect(await get("?period=90d&week=2026-12-10")).toContain('<h3 id="week">Week of Dec 7 - 13, 2026</h3>');
  expect(html).toContain("<h4>Wed, Dec 30, 2026</h4>");
});

test("the page uses no inline style or script and loads nothing from elsewhere", async () => {
  const a = person("Person A");
  request(a, "2026-12-14T16:10Z", { turnId: turn(a, "2026-12-14T16:00Z", "2026-12-14T18:00Z") });
  turn(a, "2026-11-10T16:00Z", "2026-11-10T18:00Z");
  insertSample(t.ctx.db, ms("2026-12-19T16:00Z"), TEST_ENGINE_READING);
  set("dashboard.price_per_kwh", 0.2);
  for (const period of DASHBOARD_PERIODS) {
    const html = await get(`?period=${period}`);
    expect(html).toContain("<svg");
    expect(html).not.toMatch(/\sstyle=|<style|\son\w+=|<script(?! src="\/dashboard\/page\.js" defer><\/script>)/);
    expect(html).not.toMatch(/https?:|\/\/\w|<img|<iframe|<use|url\(/);
  }
  expect(STYLE_CSS).not.toMatch(/url\(|@import|@font-face/);
});

test("O-7: in print, the section with the hours chart moves whole, so its heading and chart stay on one page", async () => {
  const a = person("Person A");
  turn(a, "2026-12-14T16:00Z", "2026-12-14T18:00Z");
  // The chart sits directly in the section's body, which the print rule keeps whole. Checked in Chrome's print to PDF.
  expect(await get()).toMatch(/<section><h2>Is one machine enough\?<\/h2><div>(?:(?!<\/section>).)*<\/p>\s*<svg /s);
  expect(STYLE_CSS).toContain("section:has(> div > svg) { break-inside: avoid; }");
});

test("the script shows the Print button, which opens the browser's print dialog", () => {
  let click = () => {};
  let printed = 0;
  const button = { hidden: true, addEventListener: (_: string, f: () => void) => void (click = f) };
  new Function("document", "window", PAGE_JS)({ querySelector: (s: string) => (s === "#print" ? button : null) }, { print: () => void printed++ });
  expect([button.hidden, printed]).toEqual([false, 0]);
  click();
  expect(printed).toBe(1);
});

test("times follow the lab time zone across the 2026-11-01 change", async () => {
  await setUp("2026-11-03T18:00Z");
  const a = person("Person A");
  turn(a, "2026-10-31T14:00Z", "2026-10-31T15:00Z"); // 9 AM in daylight saving time
  turn(a, "2026-11-01T04:30Z", "2026-11-01T15:00Z"); // 11:30 PM to 9 AM standard time, 10.5 hours
  turn(a, "2026-11-02T15:00Z", "2026-11-02T16:00Z"); // 9 AM in standard time
  expect(textOf(await get("?period=90d&week=2026-10-28"))).toContain(
    "Week of Oct 26 - Nov 1 Week before Week after Sat, Oct 31 9:00 AM - 10:00 AM Person A Not used 11:30 PM - 9:00 AM Sun, Nov 1 Person A Not used ",
  );
  expect(textOf(await get())).toContain("Week of Nov 2 - 3 Week before Mon, Nov 2 9:00 AM - 10:00 AM Person A Not used");
});
