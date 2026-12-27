import type { MaintenanceBlock } from "@irl/shared";
import { expect, test } from "bun:test";
import type { AdminBooking, AdminCurrentTurnResponse } from "../../src/core/replies";
import {
  adminBookingsView,
  blockChoices,
  blockConfirm,
  blockCreatedToast,
  bookingWindow,
  cancelConfirm,
  endTurnConfirm,
  maintenanceConfirm,
  nowLine,
  overlapping,
  removeBlockConfirm,
  turnTitle,
} from "../../src/view/admin-bookings";
import { choiceTextWidth } from "../../src/view/profile";
import { rowTextWidth } from "../../src/view/table";
import { formatDay, formatLocalTime } from "../../src/view/time";
import { widthOf } from "../../src/view/width";
import { at, booking, holder, MIN, NOW, status, TZ } from "../support/status-fixtures";

const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const made = (id: number, name: string, start: string, end: string, over: Partial<AdminBooking> = {}): AdminBooking => ({ ...booking(id, name, start, end), owner_user_id: id, charged_ms: 0, ...over });
/** 3:15 PM to 4:15 PM on the lab's clock. */
const B = made(1, "Person B", at(90 * MIN), at(150 * MIN));
const BLOCK: MaintenanceBlock = { id: 7, start_at: at(3 * HOUR + 15 * MIN), end_at: at(5 * HOUR + 15 * MIN), removed_at: null };
const view = (o: Partial<Parameters<typeof adminBookingsView>[0]> = {}) =>
  adminBookingsView({ bookings: [], maintenance: { mode: false, blocks: [] }, status: status(), from: Date.parse("2026-12-13T06:00:00Z"), to: Date.parse("2026-12-22T06:00:00Z"), tz: TZ, now: NOW, ...o });
const rows = (o: Parameters<typeof view>[0]) => view(o).rows.map((r) => r.lines.join("\n"));
const squeeze = (s: string) => s.replace(/ {2,}/g, " ").trim();
const TURN: NonNullable<AdminCurrentTurnResponse["turn"]> = { id: 4, holder_user_id: 3, holder_display_name: "Person C", kind: "walk_up", started_at: at(-HOUR) };

test("bookings show day, time, owner, project and state in words, in lab time", () => {
  const v = view({ bookings: [made(2, "Person C", at(9 * HOUR), at(11 * HOUR), { project: { id: 1, name: "Robot arm" } }), B] });
  expect(v.header).toEqual([
    "Now: free.",
    "Maintenance mode: off.",
    "",
    "Bookings from 2026-12-13 to 2026-12-21",
    "Times are in the lab's zone, America/Chicago.",
    "",
    "  Day     Time                               Person",
  ]);
  // By start, the day of an end on another day named.
  expect(v.rows.slice(0, 2)).toEqual([
    { key: { kind: "booking", id: 1 }, lines: ["Mon 14  3:15 PM to 4:15 PM                 Person B", "  scheduled · no project"] },
    { key: { kind: "booking", id: 2 }, lines: ["Mon 14  10:45 PM to Tue 15, 12:45 AM       Person C", "  scheduled · Robot arm"] },
  ]);
  const word = (state: AdminBooking["state"], end_reason: string | null = null) => rows({ bookings: [{ ...B, state, end_reason }] })[0]!.split("\n")[1]!.trim().split(" · ")[0];
  expect([
    word("active"),
    word("completed", "booking_ended"),
    word("released", "early_end"),
    word("released", "booked_quiet"),
    word("released", "booked_quiet_final"),
    word("released", "admin_ended"),
    word("no_show", "no_show"),
    word("cancelled", "owner"),
    word("cancelled", "admin"),
    word("cancelled", "maintenance"),
    word("cancelled", "outage"),
    word("cancelled", "account_disabled"),
    word("cancelled", "new_reason"),
    word("released", null),
  ]).toEqual([
    "under way",
    "completed",
    "released early",
    "released for quiet",
    "released for quiet",
    "ended by an admin",
    "no-show",
    "cancelled by the owner",
    "cancelled by an admin",
    "cancelled for maintenance",
    "lost to an outage",
    "cancelled when the account was disabled",
    "cancelled",
    "released",
  ]);
  expect(rows({})).toEqual(["No bookings in these days.", "\nMaintenance blocks", "No blocks are planned."]);
  expect(view().rows.every((r) => r.key === null)).toBe(true);
});

test("the now line names the holder and the kind of turn, or says the machine is free", () => {
  const line = (machine: Parameters<typeof status>[0] extends infer T ? NonNullable<T> extends { machine?: infer M } ? M : never : never, now = NOW) => nowLine(status({ machine }), TZ, now, [], null);
  expect(line({})).toBe("Now: free.");
  const held = { state: "held" as const, holder: { display_name: "Person C" }, turn: { kind: "walk_up" as const, started_at: at(-HOUR) }, phase: "walk_up" as const };
  expect(line(held)).toBe("Now: in use by Person C, walk-up turn since 12:45 PM.");
  expect(line({ ...held, turn: { ...held.turn, kind: "booked" }, phase: "booked" })).toBe("Now: in use by Person C, booked turn since 12:45 PM.");
  // Held since another day.
  expect(line(held, NOW + 24 * HOUR)).toBe("Now: in use by Person C, walk-up turn since Mon 14, 12:45 PM.");
  expect(line({ phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person B" }, yours: false, no_show_at: null, end_at: at(HOUR) } })).toBe("Now: reserved for Person B until 2:45 PM.");
  expect(line({ phase: "offered", offer: { to_you: false, display_name: "Person B", expires_at: null } })).toBe("Now: offered to Person B, who is next in line.");
  expect(line({ phase: "handover", handover_until: at(MIN) })).toBe("Now: changing hands.");
  expect(line({ phase: "maintenance", free_at: at(HOUR) })).toBe("Now: in maintenance until 2:45 PM.");
  expect(line({ phase: "maintenance" })).toBe("Now: in maintenance.");
  // Without a status it is not known, and not called free.
  expect(nowLine(null, TZ, NOW, [], null)).toBe("Now: not known.");
});

test("the now line takes the name that tells two people apart from what was read of the same turn or booking", () => {
  const held = status({ machine: { state: "held", holder: { display_name: "Person C" }, turn: { kind: "walk_up", started_at: TURN.started_at }, phase: "walk_up" } });
  const named = { ...TURN, holder_display_name: "Person C (account 3)" };
  expect(nowLine(held, TZ, NOW, [], named)).toContain("in use by Person C (account 3),");
  // Another turn than the one read keeps the status's name.
  expect(nowLine(held, TZ, NOW, [], { ...named, started_at: at(-2 * HOUR) })).toContain("in use by Person C,");
  const reserved = status({ machine: { phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person B" }, yours: false, no_show_at: null, end_at: at(HOUR) } } });
  expect(nowLine(reserved, TZ, NOW, [made(5, "Person C", at(-HOUR), at(0)), made(1, "Person B (account 12)", at(0), at(HOUR))], null)).toContain("reserved for Person B (account 12) until");
});

test("maintenance mode and blocks are written in words", () => {
  const on = view({ maintenance: { mode: true, blocks: [BLOCK, { ...BLOCK, id: 8, end_at: at(24 * HOUR), removed_at: at(0) }] } });
  expect(on.header.join(" ")).toContain("Maintenance mode: on. No turns start, and bookings are cancelled as they start.");
  expect(on.rows).toEqual([
    { key: null, lines: ["No bookings in these days."] },
    { key: null, lines: ["", "Maintenance blocks"] },
    { key: { kind: "block", id: 7 }, lines: ["Mon 14  5:00 PM to 7:00 PM                 planned"] },
    { key: { kind: "block", id: 8 }, lines: ["Mon 14  5:00 PM to Tue 15, 1:45 PM         removed"] },
  ]);
  // O-2: a block that has started says so.
  const started = view({ maintenance: { mode: false, blocks: [{ ...BLOCK, start_at: at(-HOUR) }] } });
  expect(started.rows.at(-1)!.lines[0]).toEndWith("  under way");
});

test("the window starts at yesterday's lab-local midnight and spans 9 days, also across a clock change", () => {
  expect(bookingWindow(NOW, TZ, 0)).toEqual({ from: Date.parse("2026-12-13T06:00:00Z"), to: Date.parse("2026-12-22T06:00:00Z") });
  expect(bookingWindow(NOW, TZ, 1).from).toBe(Date.parse("2026-12-20T06:00:00Z"));
  // Late on Saturday, Oct 31 in the lab, which is Sunday in UTC. The clocks go back on Nov 1.
  const fall = bookingWindow(Date.parse("2026-11-01T03:00:00Z"), TZ, 0);
  expect(fall).toEqual({ from: Date.parse("2026-10-30T05:00:00Z"), to: Date.parse("2026-11-08T06:00:00Z") });
  expect(view(fall).header).toContain("Bookings from 2026-10-30 to 2026-11-07");
});

test("block choices start with Now today and step by a quarter hour in lab time", () => {
  const c = blockChoices(NOW + 2 * MIN, TZ);
  expect(c.days).toHaveLength(14);
  expect([c.days[0], c.days[13]]).toEqual([{ label: "Mon 14", day: "2026-12-14" }, { label: "Sun 27", day: "2026-12-27" }]);
  const today = c.starts("2026-12-14");
  expect(today.slice(0, 3)).toEqual([{ label: "Now", at: "now" }, { label: "2:00 PM", at: NOW + 15 * MIN }, { label: "2:15 PM", at: NOW + 30 * MIN }]);
  expect(today.at(-1)!.label).toBe("11:45 PM");
  const tomorrow = c.starts("2026-12-15");
  expect(tomorrow).toHaveLength(96);
  expect(tomorrow[0]).toEqual({ label: "12:00 AM", at: Date.parse("2026-12-15T06:00:00Z") });
  // On a quarter hour, Now stands for it.
  expect(blockChoices(NOW, TZ).starts("2026-12-14")[1]!.label).toBe("2:00 PM");
  // The current minute is 1:47 PM.
  const now = c.ends("now");
  expect([now[0], now.length, now.at(-1)!.label]).toEqual([{ label: "2:00 PM", at: NOW + 15 * MIN }, 96, "Tue 15, 1:45 PM"]);
  const later = c.ends(NOW + 15 * MIN);
  expect([later[0]!.label, later.length, later.at(-1)]).toEqual(["2:15 PM", 96, { label: "Tue 15, 2:00 PM", at: NOW + 15 * MIN + 24 * HOUR }]);
});

test("a clock change: every quarter hour is offered once, and a time that comes twice says which one it is", () => {
  const c = blockChoices(Date.parse("2026-10-31T17:00:00Z"), TZ);
  expect(c.days.map((d) => d.label).slice(0, 3)).toEqual(["Sat 31", "Sun 1", "Mon 2"]);
  const fall = c.starts("2026-11-01");
  expect(fall).toHaveLength(100);
  expect(new Set(fall.map((s) => s.label)).size).toBe(100);
  expect(fall.slice(3, 13).map((s) => s.label)).toEqual(["12:45 AM", "1:00 AM CDT", "1:15 AM CDT", "1:30 AM CDT", "1:45 AM CDT", "1:00 AM CST", "1:15 AM CST", "1:30 AM CST", "1:45 AM CST", "2:00 AM"]);
  expect(new Set(c.ends(fall[0]!.at).map((e) => e.label)).size).toBe(96);
  const spring = blockChoices(Date.parse("2026-03-07T18:00:00Z"), TZ).starts("2026-03-08");
  expect(spring).toHaveLength(92);
  expect(spring.slice(7, 9).map((s) => s.label)).toEqual(["1:45 AM", "3:00 AM"]);
  // The rows and the questions say it too.
  const twice = made(1, "Person B", iso(fall[4]!.at as number), iso(fall[9]!.at as number));
  expect(squeeze(rows({ bookings: [twice] })[0]!.split("\n")[0]!)).toBe("Sun 1 1:00 AM CDT to 1:15 AM CST Person B");
  expect(cancelConfirm(twice, TZ)).toContain("on Sun 1, 1:00 AM CDT to 1:15 AM CST?");
  expect(blockConfirm(fall[8]!.at, fall[12]!.at as number, [], TZ)[0]).toBe("Block out Sun 1 1:00 AM CST to 2:00 AM?");
});

test("the block preview lists the bookings a block would cancel", () => {
  const start = Date.parse(B.start_at);
  const end = Date.parse(B.end_at);
  const list = [B, { ...B, id: 2, state: "active" as const }, { ...B, id: 3, state: "cancelled" as const }, { ...B, id: 4, state: "completed" as const }];
  expect(overlapping(list, start + MIN, start + 2 * MIN).map((b) => b.id)).toEqual([1, 2]);
  // Half open: a block may meet a booking exactly.
  expect(overlapping([B], start - HOUR, start)).toEqual([]);
  expect(overlapping([B], end, end + HOUR)).toEqual([]);
  expect(blockConfirm(start, end, [B, made(2, "Person C", at(120 * MIN), at(180 * MIN))], TZ)).toEqual([
    "Block out Mon 14 3:15 PM to 4:15 PM?",
    "2 bookings overlap it and will be cancelled:",
    "Mon 14 3:15 PM to 4:15 PM, Person B",
    "Mon 14 3:45 PM to 4:45 PM, Person C",
    "Removing the block later does not restore them.",
    "A turn under way when it starts ends after the handover",
    "grace.",
  ]);
  expect(blockConfirm(start, end, [B], TZ)[1]).toBe("1 booking overlaps it and will be cancelled:");
  expect(blockConfirm(start, end, [B], TZ)[3]).toBe("Removing the block later does not restore the booking.");
  // Adding the block cancels the booking under way at once, however late the block starts.
  const running = { ...B, state: "active" as const };
  for (const from of ["now", start + MIN] as const) {
    const text = blockConfirm(from, end, [made(2, "Person C", at(120 * MIN), at(180 * MIN)), running], TZ).join(" ");
    expect(text).toEndWith("The booking under way is cancelled as soon as the block is added, and its turn ends after the handover grace.");
    expect(text).not.toContain("when it starts");
  }
  const none = blockConfirm(start, end, [], TZ);
  expect(none[1]).toBe("No bookings overlap it.");
  expect(none.join(" ")).not.toContain("restore");
  // A block from now names no minute, which may have passed when it is confirmed.
  expect(blockConfirm("now", end, [], TZ)[0]).toBe("Block out now to Mon 14, 4:15 PM?");
  // A day full of bookings leaves the buttons on screen.
  const many = blockConfirm(start, end, Array.from({ length: 40 }, (_, i) => made(i, "W".repeat(80), B.start_at, B.end_at)), TZ);
  expect(many).toContain("and 35 more.");
  expect(many.length).toBeLessThanOrEqual(17);
  for (const line of many) expect(widthOf(line)).toBeLessThanOrEqual(choiceTextWidth());
});

test("every confirmation states its consequence", () => {
  const told = "They are told in the client, and the unused time is credited back.";
  expect(cancelConfirm(B, TZ)).toBe(`Cancel Person B's booking on Mon 14, 3:15 PM to 4:15 PM? ${told}`);
  expect(cancelConfirm({ ...B, state: "active" }, TZ)).toBe(`Cancel Person B's booking on Mon 14, 3:15 PM to 4:15 PM? ${told} Their turn ends after the handover grace.`);
  const agent = "An unattended agent is not stopped: if nobody waits, it takes the machine again.";
  expect(endTurnConfirm(TURN, TZ, NOW)).toBe(`End Person C's walk-up turn, held since 12:45 PM? They are told in the client, and the machine passes on after the handover grace. ${agent}`);
  expect(endTurnConfirm({ ...TURN, kind: "booked" }, TZ, NOW + 24 * HOUR)).toBe(
    `End Person C's booked turn, held since Mon 14, 12:45 PM? They are told in the client, and the machine passes on after the handover grace. The rest of their booking is freed. ${agent}`,
  );
  expect(maintenanceConfirm(true)).toBe(
    "Turn maintenance mode on? The current turn ends after the handover grace. A booking under way, or one that starts while the mode is on, is cancelled and its unused time is credited back. Turning it off later restores nothing.",
  );
  expect(maintenanceConfirm(false)).toBe("Turn maintenance mode off? Turns and bookings start again as usual.");
  expect(removeBlockConfirm(BLOCK, TZ)).toBe("Remove the maintenance block on Mon 14, 5:00 PM to 7:00 PM? It no longer stops turns and bookings. The bookings it cancelled are not restored.");
  expect([0, 1, 2].map(blockCreatedToast)).toEqual([
    "Maintenance block added. 0 bookings were cancelled.",
    "Maintenance block added. 1 booking was cancelled.",
    "Maintenance block added. 2 bookings were cancelled.",
  ]);
});

test("times follow the lab time zone, not the laptop's", () => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    expect(squeeze(rows({ bookings: [B] })[0]!.split("\n")[0]!)).toBe("Mon 14 3:15 PM to 4:15 PM Person B");
    expect(blockChoices(NOW, TZ).days[0]).toEqual({ label: formatDay(NOW, TZ), day: "2026-12-14" });
    expect(blockChoices(NOW, TZ).starts("2026-12-14")[1]!.label).toBe(formatLocalTime(NOW + 15 * MIN, TZ));
    expect(squeeze(adminBookingsView({ bookings: [B], maintenance: { mode: false, blocks: [] }, status: null, from: NOW, to: NOW + HOUR, tz: "Europe/Berlin", now: NOW }).rows[0]!.lines[0]!)).toBe("Mon 14 10:15 PM to 11:15 PM Person B");
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("no bookings line is wider than 75 columns with an 80-character name and project", () => {
  const long = (id: number, ch: string, over: Partial<AdminBooking> = {}) =>
    // Across midnight and into an hour that comes twice, the widest time there is.
    made(id, ch.repeat(80), "2026-10-24T20:45:00Z", "2026-10-25T01:15:00Z", { project: { id: 1, name: ch.repeat(60) }, state: "cancelled", end_reason: "account_disabled", ...over });
  const held = status({ machine: { state: "held", holder: { display_name: "W".repeat(80) }, turn: { kind: "walk_up", started_at: at(-30 * 24 * HOUR) }, phase: "walk_up" } });
  const v = view({ bookings: [long(1, "W"), long(2, "名")], status: held, tz: "Europe/Berlin", maintenance: { mode: true, blocks: [{ ...BLOCK, start_at: "2026-10-24T20:45:00Z", end_at: "2026-10-25T01:15:00Z", removed_at: at(0) }] } });
  for (const line of v.header) expect(widthOf(line)).toBeLessThanOrEqual(75);
  for (const line of v.rows.flatMap((r) => r.lines)) expect(widthOf(line)).toBeLessThanOrEqual(rowTextWidth());
  expect(v.rows[0]!.lines[0]).toContain("Sat 24  10:45 PM to Sun 25, 2:15 AM GMT+1  W");
  // Two lines in every state.
  expect(v.rows[0]!.lines).toHaveLength(2);
  expect(v.rows.at(-1)!.lines[0]).toEndWith("removed");
});

test("a name with a newline or a tab forges no line of the list or of a question", () => {
  const forged = made(1, "Person\nB\tX", B.start_at, B.end_at, { project: { id: 1, name: "Robot\narm" } });
  const held = status({ machine: { state: "held", holder: { display_name: "Person\nC" }, turn: { kind: "walk_up", started_at: at(0) }, phase: "walk_up" } });
  const v = view({ bookings: [forged], status: held });
  const text = [...v.header, ...v.rows[0]!.lines, cancelConfirm(forged, TZ), endTurnConfirm({ ...TURN, holder_display_name: "Person\nC" }, TZ, NOW), ...blockConfirm("now", NOW + HOUR, [forged], TZ)];
  for (const line of text) expect(line).not.toMatch(/\p{Cc}/u);
  expect(text.join("\n")).toContain("in use by Person C,");
});

test("PA-423: a phase, a turn or a booking of a later release is not called free, named wrongly or over", () => {
  const MISMATCH = "The versions of this client and the lab service do not match. Start irl again, or run irl-update.";
  const now = (s: Parameters<typeof nowLine>[0], mismatch = false) => nowLine(s, TZ, NOW, [], null, mismatch);
  expect(now(status({ machine: { phase: "unknown" } }))).toBe(`Now: not known. ${MISMATCH}`);
  expect(now(null)).toBe("Now: not known.");
  expect(now(null, true)).toBe(`Now: not known. ${MISMATCH}`);
  expect(now(status({ machine: { phase: "unknown", state: "held", holder: { display_name: "Person C" }, turn: { kind: "unknown", started_at: at(0) } } }))).toStartWith("Now: in use by Person C, turn since ");
  const odd = { ...B, state: "unknown" } as const;
  expect(rows({ bookings: [odd] })[0]).toContain("state not known");
  // The preview of a block warns of it, because the service may cancel it.
  expect(overlapping([odd], Date.parse(B.start_at), Date.parse(B.end_at))).toEqual([odd]);
});

test("S-21: with several seats the now line lists every holder, and what a seat waits for", () => {
  const holders = [holder("Person C", { started_at: TURN.started_at }), holder("Person B", { kind: "booked" })];
  const turns = [{ ...TURN, holder_display_name: "Person C (account 3)" }, { ...TURN, id: 5, holder_display_name: "Person B", kind: "booked" as const, started_at: at(-10 * MIN) }];
  type Machine = NonNullable<NonNullable<Parameters<typeof status>[0]>["machine"]>;
  const line = (machine: Machine = {}, read = turns) => nowLine(status({ machine: { capacity: 4, holders, ...machine } }), TZ, NOW, [], null, false, read);
  const both = "Now: 2 of 4 seats in use: Person C (account 3), walk-up turn since 12:45 PM; Person B, booked turn since 1:35 PM.";
  expect(line()).toBe(both);
  expect(line({ phase: "handover" })).toBe(`${both} A seat is changing hands.`);
  expect(line({ phase: "offered", offer: { to_you: false, display_name: "Person D", expires_at: null } })).toBe(`${both} A seat is offered to Person D, who is next in line.`);
  expect(line({ phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person D" }, yours: false, no_show_at: null, end_at: at(HOUR) } })).toBe(
    `${both} A seat is reserved for Person D until 2:45 PM.`,
  );
  expect(line({ holders: [] })).toBe("Now: 0 of 4 seats in use.");
  expect(line({ holders: [], phase: "maintenance" })).toBe("Now: in maintenance.");
  expect(line({ holders: [], phase: "unknown" })).toStartWith("Now: not known.");
  // Two turns that began at the same moment cannot be told apart, so the status's names stand.
  expect(line({ holders: [holder("Person C", { started_at: TURN.started_at })] }, [turns[0]!, { ...turns[1]!, started_at: TURN.started_at }])).toBe("Now: 1 of 4 seats in use: Person C, walk-up turn since 12:45 PM.");
  // The whole list fits the screen.
  for (const l of view({ status: status({ machine: { capacity: 4, holders: Array(4).fill(holder("W".repeat(80))) } }) }).header) expect(widthOf(l)).toBeLessThanOrEqual(75);
});

test("S-21: with several seats the questions speak of one seat, or of every turn", () => {
  expect(turnTitle(TURN, TZ, NOW)).toBe("Person C, walk-up turn since 12:45 PM");
  expect(endTurnConfirm(TURN, TZ, NOW, true)).toBe(
    "End Person C's walk-up turn, held since 12:45 PM? They are told in the client, and their seat passes on after the handover grace. An unattended agent is not stopped: if nobody waits, it takes a seat again.",
  );
  expect(maintenanceConfirm(true, true)).toStartWith("Turn maintenance mode on? Every current turn ends after the handover grace. A booking under way,");
  expect(maintenanceConfirm(false, true)).toBe(maintenanceConfirm(false));
  const active = (id: number) => made(id, "Person B", at(-HOUR), at(HOUR), { state: "active" });
  const asks = (overlaps: AdminBooking[]) => blockConfirm("now", NOW + HOUR, overlaps, TZ, true).join(" ");
  expect(asks([])).toEndWith("Every turn under way when it starts ends after the handover grace.");
  const others = "Every other turn under way when the block starts ends after the grace too.";
  expect(asks([active(1)])).toEndWith(`The booking under way is cancelled as soon as the block is added, and its turn ends after the handover grace. ${others}`);
  expect(asks([active(1), active(2)])).toEndWith(`The bookings under way are cancelled as soon as the block is added, and their turns end after the handover grace. ${others}`);
});
