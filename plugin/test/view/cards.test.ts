import { expect, test } from "bun:test";
import { activeCard, cardText, type CardInput } from "../../src/view/cards";
import { widthOf } from "../../src/view/width";
import { at, MIN, NOW, state, status, TZ } from "../support/status-fixtures";

const RULES = status().rules;
const ctx = { now: NOW, tz: TZ, rules: RULES };

/** One of every card, with the longest values each can carry. */
const ALL: CardInput[] = [
  { type: "still_there", release_at: at(5 * MIN) },
  { type: "still_there", release_at: null },
  { type: "rejoin" },
  { type: "here", no_show_at: at(99 * MIN + 59_000) },
  { type: "here", no_show_at: null },
  { type: "offer", expires_at: at(99 * MIN + 59_000) },
  { type: "offer", expires_at: null },
  { type: "booking_warning", starts_at: at(-13 * 60 * MIN + 10 * MIN), minutes_before: 10, kind: "maintenance" },
  { type: "booking_cancelled", start_at: at(-13 * 60 * MIN + 10 * MIN), by: "maintenance" },
  { type: "booking_cancelled", start_at: null, by: "admin" },
  { type: "queue_removed", reason: "contact_timeout" },
  { type: "queue_removed", reason: "offer_lapsed" },
];

test("the still-there card matches section 4.6", () => {
  expect(cardText({ type: "still_there", release_at: at(5 * MIN) }, ctx)).toEqual({
    title: "Are you still there?",
    lines: ["No prompts for 25 minutes.", "Your booking is released in 5 minutes."],
    buttons: ["I'm still here", "Release it now"],
  });
});

test("each card's copy matches the plan's card table", () => {
  expect(cardText({ type: "rejoin" }, ctx)).toEqual({
    title: "Your turn has ended",
    lines: ["Your agent paused. Its next request is waiting.", "Rejoin to wait for the machine again."],
    buttons: ["Rejoin the queue", "Cancel the request"],
  });
  expect(cardText({ type: "here", no_show_at: at(6 * MIN + 30_000) }, ctx)).toEqual({
    title: "Your booking has started",
    lines: ["Send a prompt or press I'm here within 6:30."],
    buttons: ["I'm here"],
  });
  expect(cardText({ type: "offer", expires_at: at(2 * MIN) }, ctx)).toEqual({
    title: "The machine is yours to start",
    lines: ["Start within 2:00 or it passes to the next person."],
    buttons: ["Start now"],
  });
  const start = at(10 * MIN);
  expect(cardText({ type: "booking_warning", starts_at: start, minutes_before: 10, kind: "booking" }, ctx)).toEqual({
    title: "",
    lines: ["A booking starts at 1:55 PM. Your turn ends in 10 minutes."],
    buttons: [],
  });
  expect(cardText({ type: "booking_cancelled", start_at: start, by: "admin" }, ctx).lines).toEqual([
    "Your booking at 1:55 PM was cancelled by an admin.",
    "The time is credited back.",
  ]);
  expect(cardText({ type: "booking_cancelled", start_at: null, by: "maintenance" }, ctx).lines).toEqual([
    "One of your bookings was cancelled for maintenance.",
    "The time is credited back.",
  ]);
  expect(cardText({ type: "queue_removed", reason: "contact_timeout" }, ctx).lines).toEqual(["You left the queue: no contact for 2 minutes."]);
  expect(cardText({ type: "queue_removed", reason: "offer_lapsed" }, ctx).lines).toEqual(["You left the queue: the machine was offered and not started."]);
});

const DIALOGS = ["still_there", "rejoin", "here", "offer"];

test("each card's text fits 60 columns, the width of a medium dialog", () => {
  // The toasts' copy is one message that the toast wraps.
  for (const card of ALL.filter((c) => DIALOGS.includes(c.type))) {
    const t = cardText(card, ctx);
    for (const l of [t.title, ...t.lines]) expect(widthOf(l)).toBeLessThanOrEqual(60);
    // The buttons as the card draws them, on one row.
    expect(widthOf(t.buttons.map((b) => `[ ${b} ]`).join("   "))).toBeLessThanOrEqual(60);
  }
});

test("10.4: every card says its state in words", () => {
  for (const card of ALL) {
    const t = cardText(card, ctx);
    for (const l of [...t.lines, ...t.buttons]) expect(l).toMatch(/[A-Za-z]{2,}.*[A-Za-z]{2,}/);
    expect(t.lines.length).toBeGreaterThan(0);
    // Cards drawn as dialogs have a title and at least one button. The rest are toasts.
    if (DIALOGS.includes(card.type)) {
      expect(t.title).toMatch(/[A-Za-z]{2,}/);
      expect(t.buttons.length).toBeGreaterThan(0);
    }
  }
});

test("the still-there card uses the rules: 25 quiet minutes and 5 minutes left at the defaults", () => {
  const rules = { ...RULES, quiet_release_minutes: 45, still_there_lead_minutes: 10 };
  expect(cardText({ type: "still_there", release_at: at(10 * MIN) }, { ...ctx, rules }).lines).toEqual([
    "No prompts for 35 minutes.",
    "Your booking is released in 10 minutes.",
  ]);
  // The minutes left are rounded up.
  expect(cardText({ type: "still_there", release_at: at(4 * MIN + 1_000) }, ctx).lines[1]).toBe("Your booking is released in 5 minutes.");
  // Paused timers (S-22) leave no release time, so no time is given.
  expect(cardText({ type: "still_there", release_at: null }, ctx).lines[1]).toBe("Your booking will be released soon.");
});

test("a warning names what starts from the card's kind, not from the status", () => {
  const start = at(5 * MIN);
  expect(cardText({ type: "booking_warning", starts_at: start, minutes_before: 5, kind: "maintenance" }, ctx).lines).toEqual([
    "Maintenance starts at 1:50 PM. Your turn ends in 5 minutes.",
  ]);
  // F-1: a booking made inside the warning window is named before any status lists it.
  expect(cardText({ type: "booking_warning", starts_at: start, minutes_before: 5, kind: "booking" }, ctx).lines).toEqual([
    "A booking starts at 1:50 PM. Your turn ends in 5 minutes.",
  ]);
});

test("the card that shows follows the state: Rejoin, still there, then I'm here or the offer when nothing is held", () => {
  expect(activeCard(state())).toBeNull();
  expect(activeCard(state({ status: null }))).toBeNull();
  const stillThere = status({ cards: [{ type: "booking_warning", starts_at: at(5 * MIN), minutes_before: 5, kind: "booking" }, { type: "still_there", release_at: at(5 * MIN) }] });
  expect(activeCard(state({ status: stillThere }))).toEqual({ type: "still_there", release_at: at(5 * MIN) });
  expect(activeCard(state({ status: stillThere, hold: { mode: "paused", count: 1 } }))).toEqual({ type: "rejoin" });
  expect(activeCard(state({ status: null, hold: { mode: "paused", count: 1 } }))).toEqual({ type: "rejoin" });
  // A booking warning alone is a toast, not a card.
  expect(activeCard(state({ status: status({ cards: [{ type: "booking_warning", starts_at: at(5 * MIN), minutes_before: 5, kind: "booking" }] }) }))).toBeNull();

  const reserved = status({
    machine: { phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person B" }, yours: true, no_show_at: at(7 * MIN), end_at: at(75 * MIN) } },
  });
  expect(activeCard(state({ status: reserved }))).toEqual({ type: "here", no_show_at: at(7 * MIN) });
  const offered = status({ machine: { phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: at(2 * MIN) } } });
  expect(activeCard(state({ status: offered }))).toEqual({ type: "offer", expires_at: at(2 * MIN) });
  // S-25: a held request is sent at once, so neither card shows.
  expect(activeCard(state({ status: reserved, hold: { mode: "waiting", count: 1 } }))).toBeNull();
  expect(activeCard(state({ status: offered, hold: { mode: "waiting", count: 1 } }))).toBeNull();
  // Someone else's booking or offer shows nothing.
  const theirs = status({ machine: { phase: "offered", offer: { to_you: false, display_name: "Person A", expires_at: at(2 * MIN) } } });
  expect(activeCard(state({ status: theirs }))).toBeNull();
});

test("PA-108: a time on another day than the lab's current day shows its day first", () => {
  // NOW is Mon 14 at 1:45 PM in the lab.
  expect(cardText({ type: "booking_cancelled", start_at: "2026-12-18T20:00:00Z", by: "admin" }, ctx).lines[0]).toBe(
    "Your booking at Fri 18, 2:00 PM was cancelled by an admin.",
  );
  expect(cardText({ type: "booking_cancelled", start_at: "2026-12-15T06:30:00Z", by: "maintenance" }, ctx).lines[0]).toBe(
    "Your booking at Tue 15, 12:30 AM was cancelled for maintenance.",
  );
  // At 11:50 PM on Mon 14.
  expect(cardText({ type: "booking_warning", starts_at: "2026-12-15T06:00:00Z", minutes_before: 10, kind: "maintenance" }, { ...ctx, now: Date.parse("2026-12-15T05:50:00Z") }).lines[0]).toBe(
    "Maintenance starts at Tue 15, 12:00 AM. Your turn ends in 10 minutes.",
  );
});

test("PA-109: minutes are counted from when the card shows, and 1 minute is singular", () => {
  const start = at(3 * MIN);
  // A 5-minute warning the service sends already due, 3 minutes before the booking.
  expect(cardText({ type: "booking_warning", starts_at: start, minutes_before: 5, kind: "booking" }, ctx).lines[0]).toBe(
    "A booking starts at 1:48 PM. Your turn ends in 3 minutes.",
  );
  expect(cardText({ type: "booking_warning", starts_at: at(40_000), minutes_before: 5, kind: "maintenance" }, ctx).lines[0]).toBe(
    "Maintenance starts at 1:45 PM. Your turn ends in 1 minute.",
  );
  expect(cardText({ type: "still_there", release_at: at(30_000) }, ctx).lines[1]).toBe("Your booking is released in 1 minute.");
  const one = { ...RULES, quiet_release_minutes: 6, still_there_lead_minutes: 5 };
  expect(cardText({ type: "still_there", release_at: at(5 * MIN) }, { ...ctx, rules: one }).lines[0]).toBe("No prompts for 1 minute.");
});

test("a new device on the account is the last card: the oldest notice, with a status for the lab's time zone", () => {
  const older = { id: 2, name: "Old laptop", platform: "macOS", enrolled_at: at(-60 * MIN), last_used_at: at(-60 * MIN), limited_until: null };
  const newer = { ...older, id: 3, name: "New laptop", enrolled_at: at(-MIN) };
  // PA-111: the oldest first, so each notice gets its own card in order.
  expect(activeCard(state({ deviceNotices: [older, newer] }))).toEqual({ type: "device_notice", device: older });
  expect(activeCard(state({ deviceNotices: [newer] }))).toEqual({ type: "device_notice", device: newer });
  expect(activeCard(state({ deviceNotices: [older], status: null }))).toBeNull();
  const offered = status({ machine: { phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: at(2 * MIN) } } });
  expect(activeCard(state({ deviceNotices: [older], status: offered }))!.type).toBe("offer");
});

test("the device notice fits its large dialog at 80 columns: 74 columns of text", () => {
  const device = { id: 2, name: "D".repeat(64), platform: "P".repeat(32), enrolled_at: at(-MIN), last_used_at: at(-MIN), limited_until: null };
  const t = cardText({ type: "device_notice", device }, ctx);
  for (const l of [t.title, ...t.lines]) expect(widthOf(l)).toBeLessThanOrEqual(74);
  expect(widthOf(t.buttons.map((b) => `[ ${b} ]`).join("   "))).toBeLessThanOrEqual(74);
});

test("PA-423: a value of a later release names no reason, and an unknown phase or state offers nothing", () => {
  const text = (card: CardInput) => cardText(card, ctx).lines;
  expect(text({ type: "booking_cancelled", start_at: null, by: "unknown" })).toEqual(["One of your bookings was cancelled."]);
  expect(text({ type: "queue_removed", reason: "unknown" })).toEqual(["You left the queue."]);
  expect(text({ type: "booking_warning", starts_at: at(10 * MIN), minutes_before: 10, kind: "unknown" })[0]).toStartWith("Other use of the machine");
  const offer = { to_you: true, display_name: "Person B", expires_at: at(MIN) };
  const reserved = { booking_id: 1, owner: { display_name: "Person B" }, yours: true, no_show_at: at(MIN), end_at: at(60 * MIN) };
  expect(activeCard(state({ status: status({ machine: { phase: "offered", offer } }) }))?.type).toBe("offer");
  for (const machine of [{ phase: "unknown" }, { phase: "offered", state: "unknown" }, { phase: "reserved", state: "unknown" }] as const)
    expect(activeCard(state({ status: status({ machine: { ...machine, offer, reserved } }) }))).toBeNull();
  expect(activeCard(state({ status: status({ machine: { phase: "unknown" }, cards: [{ type: "still_there", release_at: null }] }) }))?.type).toBe("still_there");
});

test("PA-431: the Rejoin card says that the agent goes on by itself, unless the service is from before that rule", () => {
  const hold = { mode: "paused" as const, count: 1 };
  const card = activeCard(state({ status: status({ machine: { agents_may_resume: false } }), hold }))!;
  expect(cardText(card, ctx).lines.at(-1)).toBe("It resumes once the machine is free for 5 minutes.");
  expect(activeCard(state({ hold }))).toEqual({ type: "rejoin" });
});

test("PA-432: the warning that people waiting end a booked turn says how to keep the machine", () => {
  const lines = cardText({ type: "booking_warning", starts_at: at(5 * MIN), minutes_before: 5, kind: "queue" }, ctx).lines;
  expect(lines[0]).toMatch(/^Your booking ends at \S+ [AP]M and someone is waiting\. Your turn ends in 5 minutes\.$/);
  expect(lines[1]).toBe("Use /extend to keep the machine.");
});

test("a warning never names more minutes than its lead, though the service's clock reads a little behind", () => {
  for (const [lead, left] of [[1, "1 minute"], [5, "5 minutes"]] as const) {
    const card = { type: "booking_warning" as const, starts_at: at(lead * MIN), minutes_before: lead, kind: "booking" as const };
    for (const behind of [0, 7]) expect(cardText(card, { ...ctx, now: NOW - behind }).lines[0]).toEndWith(`Your turn ends in ${left}.`);
  }
});

test("an offer shows its card while the agent is paused, but not in a state of a later release", () => {
  const hold = { mode: "paused" as const, count: 1 };
  const offer = { to_you: true, display_name: "Person B", expires_at: at(2 * MIN) };
  expect(activeCard(state({ hold, status: status({ machine: { phase: "offered", offer } }) }))).toEqual({ type: "offer", expires_at: offer.expires_at });
  expect(activeCard(state({ hold, status: status({ machine: { phase: "offered", offer: { ...offer, to_you: false } } }) }))).toEqual({ type: "rejoin" });
  expect(activeCard(state({ hold, status: status({ machine: { phase: "unknown", offer } }) }))).toEqual({ type: "rejoin" });
  // A request that waits is sent on the offer, so it needs no card.
  expect(activeCard(state({ hold: { mode: "waiting", count: 1 }, status: status({ machine: { phase: "offered", offer } }) }))).toBeNull();
});

test("S-21: with several seats the offer and the Rejoin card speak of a seat", () => {
  const four = { ...ctx, rules: { ...RULES, capacity: 4 } };
  expect(cardText({ type: "offer", expires_at: at(2 * MIN) }, four).title).toBe("A seat is yours to start");
  expect(cardText({ type: "rejoin", resumes: true }, four).lines.at(-1)).toBe("It resumes once a seat is free for 5 minutes.");
  const one = { ...ctx, rules: { ...RULES, capacity: 1 } };
  expect(cardText({ type: "offer", expires_at: null }, one).title).toBe("The machine is yours to start");
  expect(cardText({ type: "rejoin", resumes: true }, one).lines.at(-1)).toBe("It resumes once the machine is free for 5 minutes.");
});
