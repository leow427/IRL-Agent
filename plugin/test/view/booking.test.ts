import { expect, test } from "bun:test";
import type { CalendarResponse, OwnBookingsResponse } from "../../src/core/replies";
import { choiceTextWidth } from "../../src/view/profile";
import { BOOK_KEYS, BOOKING_COPY, bookConfirm, bookingChoices, bookScreen, cancelText, cannotExtend, extendOptions, releaseText, runningBooking, upcoming } from "../../src/view/booking";
import { isOnStep, localMidnight, nextDay } from "../../../service/src/scheduler/lab-time";
import { formatLocalTime } from "../../src/view/time";
import { widthOf } from "../../src/view/width";
import { at, booking, MIN, NOW, TZ } from "../support/status-fixtures";

const HOUR = 60 * MIN;
const RULES = { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5 };
/** Person A holds 3:00 to 4:00 PM on Monday 14 (NOW is 1:45 PM), and maintenance holds Tuesday 8 to 10 AM. */
const CAL: CalendarResponse = {
  bookings: [booking(1, "Person A", "2026-12-14T21:00:00Z", "2026-12-14T22:00:00Z")],
  blocks: [{ id: 1, start_at: "2026-12-15T14:00:00Z", end_at: "2026-12-15T16:00:00Z" }],
  time_zone: TZ,
  rules: RULES,
};
/** Four of the five hours are used on Monday. */
const OWN: OwnBookingsResponse = { bookings: [], cap: [{ day: "2026-12-14", charged_ms: 4 * HOUR, cap_ms: 5 * HOUR }] };
const local = (ms: number) => formatLocalTime(ms, TZ);

test("S-17 and S-26: starts are on 15-minute steps and at least 30 minutes ahead", () => {
  const c = bookingChoices(NOW, TZ, RULES, OWN, CAL);
  // Today through the horizon's last day, 7 days ahead.
  expect(c.days).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"]);
  const today = c.starts("2026-12-14");
  expect(local(today[0]!)).toBe("2:15 PM");
  for (const t of today) expect((t - Date.parse("2026-12-14T06:00:00Z")) % (15 * MIN)).toBe(0);
  // Person A's hour is not offered.
  expect(today.map(local)).toEqual(expect.arrayContaining(["2:45 PM", "4:00 PM"]));
  expect(today.map(local)).not.toContain("3:00 PM");
  expect(today.map(local)).not.toContain("3:45 PM");
  // Two minutes later, 2:15 PM is less than 30 minutes ahead.
  expect(local(bookingChoices(NOW + 2 * MIN, TZ, RULES, OWN, CAL).starts("2026-12-14")[0]!)).toBe("2:30 PM");
  // Maintenance is not offered, and the last start ends within the horizon.
  const tuesday = bookingChoices(NOW, TZ, RULES, OWN, CAL).starts("2026-12-15").map(local);
  expect(tuesday).toContain("7:45 AM");
  expect(tuesday).not.toContain("8:00 AM");
  expect(tuesday).toContain("10:00 AM");
  expect(c.starts("2026-12-21").map(local).at(-1)).toBe("1:30 PM");
});

test("S-02: ends stop at the day's remaining cap and at the next booking", () => {
  const c = bookingChoices(NOW, TZ, RULES, OWN, CAL);
  const [first] = c.starts("2026-12-14");
  expect(c.ends(first!).map(local)).toEqual(["2:30 PM", "2:45 PM", "3:00 PM"]);
  const four = c.starts("2026-12-14").find((t) => local(t) === "4:00 PM")!;
  expect(c.ends(four).map(local)).toEqual(["4:15 PM", "4:30 PM", "4:45 PM", "5:00 PM"]);
  expect(c.left("2026-12-14")).toBe(HOUR);
  // A day with no use yet has the whole cap.
  expect(c.left("2026-12-16")).toBe(5 * HOUR);
  expect(c.ends(c.starts("2026-12-16")[0]!).length).toBe(20);
  // A day whose cap is used offers nothing.
  const full = bookingChoices(NOW, TZ, RULES, { bookings: [], cap: [{ day: "2026-12-16", charged_ms: 5 * HOUR, cap_ms: 5 * HOUR }] }, CAL);
  expect(full.days).not.toContain("2026-12-16");
  expect(full.starts("2026-12-16")).toEqual([]);
});

test("the confirmation names the day, the times, the project and the cap left", () => {
  const start = Date.parse("2026-12-14T22:00:00Z");
  expect(bookConfirm(start, start + HOUR, TZ, "Robot arm", () => HOUR).lines.join(" ")).toBe(
    "Book Mon 14 4:00 PM to 5:00 PM for Robot arm? This uses 1 hour of your 1 hour left that day.",
  );
  expect(bookConfirm(start, start + 90 * MIN, TZ, null, () => 5 * HOUR).lines.join(" ")).toBe("Book Mon 14 4:00 PM to 5:30 PM? This uses 1 hour 30 minutes of your 5 hours left that day.");
  // What the service says about starting it (S-04).
  expect(bookConfirm(start, start + HOUR, TZ, null, () => HOUR, 5).lines.join(" ")).toEndWith("left that day. When it starts, send a prompt or press I'm here within 5 minutes, or you lose it.");
  expect(bookConfirm(start, start + HOUR, TZ, null, () => HOUR, 1).lines.join(" ")).toContain("within 1 minute,");
  expect(BOOKING_COPY.dayLeft(90 * MIN)).toBe("1 hour 30 minutes left");
  expect(bookConfirm(start, start + HOUR, TZ, null, () => HOUR).buttons).toEqual(["Book", "Not now"]);
  // Across midnight, each day's use and cap left are named.
  const late = Date.parse("2026-12-15T05:00:00Z");
  const left = (day: string) => (day === "2026-12-14" ? HOUR : 3 * HOUR);
  expect(bookConfirm(late, late + 3 * HOUR, TZ, "Robot arm", left).lines.join(" ")).toBe(
    "Book Mon 14 11:00 PM to Tue 15, 2:00 AM for Robot arm? This uses 1 hour of your 1 hour left on Mon 14 and 2 hours of your 3 hours left on Tue 15.",
  );
});

test("a day whose clock change skips midnight starts at its first minute, as the service reads it", () => {
  // Santiago moves from 12:00 AM to 1:00 AM on Sunday 6 September 2026.
  const SCL = "America/Santiago";
  const start = Date.parse("2026-09-06T03:00:00Z");
  const left = (day: string) => (day === "2026-09-05" ? 2 * HOUR : HOUR);
  expect(bookConfirm(start, start + 90 * MIN, SCL, null, left).lines.join(" ")).toBe(
    "Book Sat 5 11:00 PM to Sun 6, 1:30 AM? This uses 1 hour of your 2 hours left on Sat 5 and 30 minutes of your 1 hour left on Sun 6.",
  );
  // With 2-hour steps, 10:00 PM to 2:00 AM is one step of three hours: two on Saturday and one on Sunday.
  const rules = { ...RULES, step_minutes: 120, daily_cap_minutes: 1440 };
  const own = { bookings: [], cap: [{ day: "2026-09-05", charged_ms: 22 * HOUR, cap_ms: 24 * HOUR }, { day: "2026-09-06", charged_ms: 23 * HOUR, cap_ms: 24 * HOUR }] };
  const c = bookingChoices(Date.parse("2026-09-05T12:00:00Z"), SCL, rules, own, { ...CAL, time_zone: SCL, bookings: [], blocks: [] });
  const ten = Date.parse("2026-09-06T02:00:00Z");
  expect(c.starts("2026-09-05")).toContain(ten);
  expect(c.ends(ten)).toEqual([Date.parse("2026-09-06T05:00:00Z")]);
});

test("S-02 across midnight: each day's part of a booking is held to that day's cap left", () => {
  const own = { bookings: [], cap: [{ day: "2026-12-14", charged_ms: 4 * HOUR, cap_ms: 5 * HOUR }, { day: "2026-12-15", charged_ms: 2 * HOUR, cap_ms: 5 * HOUR }] };
  const c = bookingChoices(NOW, TZ, RULES, own, { ...CAL, bookings: [], blocks: [] });
  const eleven = c.starts("2026-12-14").find((t) => local(t) === "11:00 PM")!;
  const ends = c.ends(eleven);
  // One hour left on Monday, three on Tuesday.
  expect(ends.length).toBe(16);
  expect(local(ends.at(-1)!)).toBe("3:00 AM");
});

test("S-17 on daylight saving days: every start and end is on a step of the lab's clock, as the service checks", () => {
  for (const [now, step] of [
    [Date.parse("2026-03-06T18:00:00Z"), 45],
    [Date.parse("2026-10-30T17:00:00Z"), 45],
    [Date.parse("2026-03-06T18:00:00Z"), 90],
    [Date.parse("2026-10-30T17:00:00Z"), 120],
    [Date.parse("2026-03-06T18:00:00Z"), 10],
    [Date.parse("2026-10-30T17:00:00Z"), 20],
  ] as const) {
    const rules = { ...RULES, step_minutes: step, daily_cap_minutes: 1440 };
    const c = bookingChoices(now, TZ, rules, { bookings: [], cap: [] }, { ...CAL, bookings: [], blocks: [] });
    // On the day of the clock change, every instant the service accepts is offered, and no other. Zone offsets are
    // whole multiples of 5 minutes, so the service is asked on a 5-minute lattice.
    const day = c.days.find((d) => d.endsWith("-08") || d.endsWith("-01"))!;
    const accepted: number[] = [];
    for (let t = localMidnight(day, TZ); t < localMidnight(nextDay(day), TZ); t += 5 * MIN) if (isOnStep(t, TZ, step)) accepted.push(t);
    const starts = c.starts(day);
    expect(starts).toEqual(accepted);
    expect(starts.length).toBeGreaterThan(10);
    starts.forEach((s, i) => {
      if (i % 4 === 0) for (const e of c.ends(s).slice(0, 40)) expect(isOnStep(e, TZ, step)).toBe(true);
    });
  }
}, 30_000);

test("the choices take linear time: 1-minute steps with no cap stay fast", () => {
  const rules = { ...RULES, step_minutes: 1, daily_cap_minutes: 1440, horizon_days: 14 };
  const begin = performance.now();
  const c = bookingChoices(NOW, TZ, rules, { bookings: [], cap: [] }, { ...CAL, bookings: [], blocks: [] });
  let starts = 0;
  for (const day of c.days) starts += c.starts(day).length;
  expect(c.ends(c.starts(c.days[1]!)[0]!).length).toBeGreaterThan(1440);
  // Linear, this takes tens of milliseconds, so the bound holds under heavy CI load. Quadratic, it took from 10
  // seconds to minutes.
  expect(performance.now() - begin).toBeLessThan(2_000);
  expect(starts).toBeGreaterThan(19_000);
}, 30_000);

test("days are offered only within the 14 days a calendar read covers, whatever the horizon", () => {
  const c = bookingChoices(NOW, TZ, { ...RULES, horizon_days: 21 }, OWN, CAL);
  expect(c.days.at(-1)).toBe("2026-12-28");
  expect(c.starts("2026-12-29")).toEqual([]);
});

test("the booking dialogs fit the medium dialog's text width", () => {
  const long = "P".repeat(60);
  const b = booking(8, "Person B", "2026-12-14T23:00:00Z", "2026-12-15T07:00:00Z", { yours: true });
  const late = Date.parse("2026-12-15T05:00:00Z");
  for (const t of [bookConfirm(late, late + 3 * HOUR, TZ, long, () => HOUR), cancelText(b, TZ), releaseText("booked"), releaseText("walk_up")]) {
    const buttons = t.buttons.map((x, i) => `${i === 0 ? ">" : " "} [ ${x} ]`).join("   ");
    for (const l of [t.title, ...t.lines, buttons]) expect(widthOf(l)).toBeLessThanOrEqual(choiceTextWidth());
  }
  expect(choiceTextWidth()).toBe(56);
});

test("/release and /extend say what they do, and /extend offers the ends after the running booking", () => {
  expect(releaseText("booked")).toEqual({ title: "End your turn now?", lines: ["The rest of your booking is freed."], buttons: ["End my turn", "Keep it"] });
  expect(releaseText("walk_up")).toEqual({ title: "End your turn now?", lines: [], buttons: ["End my turn", "Keep it"] });
  const running = booking(7, "Person B", "2026-12-14T19:00:00Z", "2026-12-14T20:00:00Z", { yours: true, state: "active" });
  const later = booking(8, "Person B", "2026-12-15T19:00:00Z", "2026-12-15T20:00:00Z", { yours: true });
  const own = { ...OWN, bookings: [later, running] };
  expect(runningBooking(own, NOW)).toEqual(running);
  expect(runningBooking({ ...own, bookings: [later] }, NOW)).toBeNull();
  // From 2:00 PM, up to Person A's booking at 3:00 PM, within the hour of cap left.
  const ends = bookingChoices(NOW, TZ, RULES, own, CAL).ends(Date.parse(running.end_at));
  expect(extendOptions(ends, TZ, Date.parse(running.end_at))).toEqual([
    { title: "2:15 PM", value: Date.parse("2026-12-14T20:15:00Z"), description: "15 minutes more" },
    { title: "2:30 PM", value: Date.parse("2026-12-14T20:30:00Z"), description: "30 minutes more" },
    { title: "2:45 PM", value: Date.parse("2026-12-14T20:45:00Z"), description: "45 minutes more" },
    { title: "3:00 PM", value: Date.parse("2026-12-14T21:00:00Z"), description: "1 hour more" },
  ]);
});

test("/extend says which thing stands in the way", () => {
  const end = Date.parse("2026-12-14T20:00:00Z");
  const why = (cal: Partial<CalendarResponse>, left = HOUR) => cannotExtend(end, () => left, { ...CAL, bookings: [], blocks: [], ...cal });
  const next = booking(1, "Person A", "2026-12-14T20:00:00Z", "2026-12-14T21:00:00Z");
  expect(why({ bookings: [next] }, 0)).toBe("Your booking cannot be extended: Person A has booked the time after it.");
  expect(why({ bookings: [{ ...next, yours: true }] })).toBe("Your booking cannot be extended: your next booking comes right after it.");
  expect(why({ blocks: [{ id: 1, start_at: "2026-12-14T20:10:00Z", end_at: "2026-12-14T21:00:00Z" }] })).toBe("Your booking cannot be extended: there is maintenance after it.");
  expect(why({ bookings: CAL.bookings }, 0)).toBe("Your booking cannot be extended: you have no time left to book on Mon 14.");
  expect(why({}, 8.6 * MIN)).toBe("Your booking cannot be extended: you have only 8 minutes left to book on Mon 14.");
  // The end of what can be booked at all.
  expect(why({})).toBe("Your booking cannot be extended: no later end can be booked.");
  // A cap of a whole day.
  expect(BOOKING_COPY.dayLeft(24 * HOUR)).toBe("24 hours left");
});

test("the person's upcoming bookings are listed in order, with the selected one marked", () => {
  const running = booking(7, "Person B", "2026-12-14T19:00:00Z", "2026-12-14T20:00:00Z", { yours: true, state: "active" });
  const later = booking(8, "Person B", "2026-12-15T19:00:00Z", "2026-12-15T20:00:00Z", { yours: true, project: { id: 1, name: "Robot arm" } });
  const done = booking(9, "Person B", "2026-12-13T19:00:00Z", "2026-12-13T20:00:00Z", { yours: true, state: "completed" });
  const list = upcoming({ bookings: [later, done, running], cap: [] }, NOW);
  expect(list).toEqual([running, later]);
  const lines = bookScreen(list, TZ, 1);
  expect(lines).toEqual([
    `Your bookings · times in the lab's zone, ${TZ}`,
    "",
    "  Mon 14  1:00 PM to 2:00 PM · running",
    "> Tue 15  1:00 PM to 2:00 PM · Robot arm",
    "",
    BOOK_KEYS.join(" · "),
  ]);
  expect(bookScreen([], TZ, 0)[2]).toBe("You have no bookings coming up.");
  expect(cancelText(later, TZ)).toEqual({ title: "Cancel this booking?", lines: ["Tue 15 1:00 PM to 2:00 PM"], buttons: ["Cancel the booking", "Keep it"] });
});

test("no line is wider than 80 columns", () => {
  const long = "P".repeat(80);
  const b = booking(8, "Person B", "2026-12-14T23:00:00Z", "2026-12-15T07:00:00Z", { yours: true, project: { id: 1, name: long } });
  const start = Date.parse(b.start_at);
  const lines = [...bookScreen([b], TZ, 0), ...bookConfirm(start, Date.parse(b.end_at), TZ, long.slice(0, 60), () => HOUR).lines, ...cancelText(b, TZ).lines];
  for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(80);
});

test("PA-423: a booking in a state of a later release is listed, takes its time and is not extended", () => {
  const odd = booking(1, "Person B", at(-MIN), at(60 * MIN), { yours: true, state: "unknown" });
  const own = { bookings: [odd], cap: [] };
  expect(upcoming(own, NOW)).toEqual([odd]);
  expect(bookScreen(upcoming(own, NOW), TZ, 0).join("\n")).toContain("state not known");
  // `/extend` finds it only when no booking that it can extend runs now.
  expect(runningBooking(own, NOW)).toEqual(odd);
  const known = booking(2, "Person B", at(0), at(60 * MIN), { yours: true, state: "active" });
  expect(runningBooking({ bookings: [odd, known], cap: [] }, NOW)).toEqual(known);
  const first = (bookings: typeof own.bookings) => local(bookingChoices(NOW, TZ, RULES, OWN, { ...CAL, bookings }).starts("2026-12-14")[0]!);
  expect([first([]), first([odd])]).toEqual(["2:15 PM", "2:45 PM"]);
});

test("S-21: a time is offered while fewer people than there are seats have booked it, and never over an own booking or maintenance", () => {
  const three = ["2026-12-14T21:00:00Z", "2026-12-14T22:00:00Z"] as const;
  const others = (n: number) => ["Person A", "Person C", "Person D", "Person E"].slice(0, n).map((name, i) => booking(i + 1, name, ...three));
  const today = (bookings: typeof CAL.bookings, capacity?: number, blocks = CAL.blocks) => {
    const c = bookingChoices(NOW, TZ, { ...RULES, capacity }, OWN, { ...CAL, bookings, blocks });
    return { starts: c.starts("2026-12-14").map(local), ends: c.ends(Date.parse("2026-12-14T20:30:00Z")).map(local) };
  };
  expect(today(others(3), 4).starts).toContain("3:00 PM");
  expect(today(others(3), 4).ends.at(-1)).toBe("3:30 PM");
  expect(today(others(4), 4).starts).not.toContain("3:00 PM");
  expect(today(others(4), 4).ends.at(-1)).toBe("3:00 PM");
  expect(today([booking(1, "Person B", ...three, { yours: true })], 4).starts).not.toContain("3:00 PM");
  expect(today([], 4, [{ id: 1, start_at: three[0], end_at: three[1] }]).starts).not.toContain("3:00 PM");
  // One person after the other takes one seat.
  const inTurn = [booking(1, "Person A", three[0], "2026-12-14T21:30:00Z"), booking(2, "Person C", "2026-12-14T21:30:00Z", three[1])];
  expect(today(inTurn, 2).starts).toEqual(expect.arrayContaining(["3:00 PM", "3:15 PM", "3:30 PM", "3:45 PM"]));
  for (const capacity of [1, undefined]) expect(today(others(1), capacity).starts).not.toContain("3:00 PM");
});

test("S-21: /extend says that every seat is booked, and names no one, when several people have the time", () => {
  const end = Date.parse("2026-12-14T20:00:00Z");
  const next = (id: number, name: string, over = {}) => booking(id, name, "2026-12-14T20:00:00Z", "2026-12-14T21:00:00Z", over);
  const why = (bookings: typeof CAL.bookings, left = HOUR) => cannotExtend(end, () => left, { ...CAL, blocks: [], bookings, rules: { ...RULES, capacity: 2 } });
  expect(why([next(1, "Person A"), next(2, "Person C")])).toBe("Your booking cannot be extended: all 2 seats are booked after it.");
  expect(why([next(1, "Person A"), next(2, "Person B", { yours: true })])).toBe("Your booking cannot be extended: your next booking comes right after it.");
  // One other booking leaves a seat, so it is not the reason.
  expect(why([next(1, "Person A")], 0)).toBe("Your booking cannot be extended: you have no time left to book on Mon 14.");
});
