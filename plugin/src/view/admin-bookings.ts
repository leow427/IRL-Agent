import type { MaintenanceBlock, MaintenanceResponse } from "@irl/shared";
import { type AdminBooking, type AdminCurrentTurnResponse, isKnown, type StatusResponse } from "../core/replies";
import { MISMATCH } from "./greeting";
import { choiceTextWidth, screenTextWidth } from "./profile";
import { seatsOf } from "./status-line";
import { type AdminListRow, type Column, rowTextWidth, table } from "./table";
import { addDays, formatDay, formatLocalTime, labDay, labInstant, labMinuteOfDay } from "./time";
import { cutName, fitLine, wrapText } from "./width";

const MIN = 60_000;
const QUARTER = 15 * MIN;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The room for a person in a row, which every name on the screen and in its questions is cut to. */
export const BOOKING_NAME_WIDTH = 30;
const COLUMNS: Column[] = [
  { title: "Day", width: 6 },
  // Wide enough for an end on another day in an hour that comes twice.
  { title: "Time", width: 33 },
  { title: "Person", width: "rest" },
];
const cut = (name: string) => cutName(name, BOOKING_NAME_WIDTH);

type Span = { start_at: string; end_at: string };
type CurrentTurn = NonNullable<AdminCurrentTurnResponse["turn"]>;
const TURN_KIND = { walk_up: "walk-up turn", booked: "booked turn", unknown: "turn" } as const;

/** "3:00 PM", and "1:30 AM CDT" for a time that the lab's clock shows twice that night. */
function clock(ms: number, tz: string): string {
  const twice = [-HOUR, HOUR].some((d) => labMinuteOfDay(ms + d, tz) === labMinuteOfDay(ms, tz));
  if (!twice) return formatLocalTime(ms, tz);
  const zone = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(ms).find((p) => p.type === "timeZoneName")!.value;
  return `${formatLocalTime(ms, tz)} ${zone}`;
}
/** The time, with its day when that is not the lab's day at `ref`. */
const clockOn = (ms: number, tz: string, ref: number) => (labDay(ms, tz) === labDay(ref, tz) ? clock(ms, tz) : `${formatDay(ms, tz)}, ${clock(ms, tz)}`);
const times = (start: number, end: number, tz: string) => `${clock(start, tz)} to ${clockOn(end, tz, start)}`;
const spanOf = (s: Span): [number, number] => [Date.parse(s.start_at), Date.parse(s.end_at)];
/** "Mon 14, 3:00 PM to 4:00 PM". */
const onDay = (s: Span, tz: string) => `${formatDay(Date.parse(s.start_at), tz)}, ${times(...spanOf(s), tz)}`;

const REASONS: Record<string, string> = {
  "released early_end": "released early",
  "released booked_quiet": "released for quiet",
  "released booked_quiet_final": "released for quiet",
  "released admin_ended": "ended by an admin",
  "cancelled owner": "cancelled by the owner",
  "cancelled admin": "cancelled by an admin",
  "cancelled maintenance": "cancelled for maintenance",
  "cancelled outage": "lost to an outage",
  "cancelled account_disabled": "cancelled when the account was disabled",
};
const STATES: Record<AdminBooking["state"], string> = {
  scheduled: "scheduled",
  active: "under way",
  completed: "completed",
  released: "released",
  no_show: "no-show",
  cancelled: "cancelled",
  unknown: "state not known",
};
const stateWords = (b: AdminBooking) => REASONS[`${b.state} ${b.end_reason}`] ?? STATES[b.state];
/** A block's state in words, as a booking's (O-2). The screen lists only blocks not yet over. */
const blockWords = (b: MaintenanceBlock, now: number) => (b.removed_at !== null ? "removed" : Date.parse(b.start_at) <= now ? "under way" : "planned");

/** The days shown, `week` weeks from this one: 9 days from yesterday on the lab's calendar. */
export function bookingWindow(now: number, tz: string, week: number): { from: number; to: number } {
  const start = addDays(labDay(now, tz), 7 * week - 1);
  return { from: labInstant(start, 0, tz), to: labInstant(addDays(start, 9), 0, tz) };
}

const NOT_KNOWN = `Now: not known. ${MISMATCH}`;

/** "walk-up turn since 12:45 PM". */
const turnWords = (t: Pick<CurrentTurn, "kind" | "started_at">, tz: string, now: number) => `${TURN_KIND[t.kind]} since ${clockOn(Date.parse(t.started_at), tz, now)}`;
/** A turn in the select that asks which one to end. */
export const turnTitle = (t: CurrentTurn, tz: string, now: number): string => `${cut(t.holder_display_name)}, ${turnWords(t, tz, now)}`;

/**
 * What the machine does now, from the live status, which names people without their accounts. The `turns` and the
 * `bookings` read give the name that tells two people apart when they are the same ones.
 */
export function nowLine(
  status: StatusResponse | null,
  tz: string,
  now: number,
  bookings: AdminBooking[],
  turn: CurrentTurn | null,
  mismatch = false,
  turns: CurrentTurn[] = turn ? [turn] : [],
): string {
  if (status === null) return mismatch ? NOT_KNOWN : "Now: not known.";
  const m = status.machine;
  const time = (iso: string) => clockOn(Date.parse(iso), tz, now);
  const holding = (t: Pick<CurrentTurn, "kind" | "started_at">, name: string) => {
    const same = turns.filter((x) => x.started_at === t.started_at);
    return `${cut(same.length === 1 ? same[0]!.holder_display_name : name)}, ${turnWords(t, tz, now)}`;
  };
  const reservedFor = (r: NonNullable<typeof m.reserved>) =>
    `reserved for ${cut(bookings.find((b) => b.id === r.booking_id)?.owner.display_name ?? r.owner.display_name)} until ${time(r.end_at)}.`;
  const seats = seatsOf(status);
  if (seats && (seats.holders.length > 0 || (isKnown(status) && m.phase !== "maintenance"))) {
    const held = seats.holders.map((h) => holding(h, h.display_name)).join("; ");
    const line = `Now: ${seats.text}${held && `: ${held}`}.`;
    if (m.phase === "handover") return `${line} A seat is changing hands.`;
    if (m.phase === "offered") return `${line} A seat is offered to ${cut(m.offer!.display_name)}, who is next in line.`;
    if (m.phase === "reserved") return `${line} A seat is ${reservedFor(m.reserved!)}`;
    return line;
  }
  if (m.turn && m.holder) return `Now: in use by ${holding(m.turn, m.holder.display_name)}.`;
  if (m.state === "unknown") return NOT_KNOWN;
  switch (m.phase) {
    case "handover":
      return "Now: changing hands.";
    case "maintenance":
      return `Now: in maintenance${m.free_at === null ? "" : ` until ${time(m.free_at)}`}.`;
    case "offered":
      return `Now: offered to ${cut(m.offer!.display_name)}, who is next in line.`;
    case "reserved":
      return `Now: ${reservedFor(m.reserved!)}`;
    case "free":
    case "walk_up":
    case "booked":
      return "Now: free.";
    case "unknown":
      return NOT_KNOWN;
  }
}

export type BookingKey = { kind: "booking" | "block"; id: number };

/**
 * The Bookings screen of `/admin` (section 10.2): the machine now, maintenance mode, the bookings from `from` to `to`
 * in every state, and the maintenance blocks not yet over. `now` is the service's time.
 */
export function adminBookingsView(o: {
  bookings: AdminBooking[];
  maintenance: MaintenanceResponse;
  status: StatusResponse | null;
  /** The status is null because this client cannot read it. */
  mismatch?: boolean;
  turn?: CurrentTurn | null;
  /** Every open turn, instead of `turn`. */
  turns?: CurrentTurn[];
  from: number;
  to: number;
  tz: string;
  now: number;
}): { header: string[]; rows: AdminListRow<BookingKey>[] } {
  const { tz } = o;
  const { mode, blocks } = o.maintenance;
  const bookings = o.bookings.toSorted((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at) || a.id - b.id);
  const cells = (s: Span, last: string) => [formatDay(Date.parse(s.start_at), tz), times(...spanOf(s), tz), last];
  const [heading, ...lines] = table(
    COLUMNS,
    [...bookings.map((b) => cells(b, cut(b.owner.display_name))), ...blocks.map((b) => cells(b, blockWords(b, o.now)))],
    rowTextWidth(),
  );
  const none = (text: string): AdminListRow<BookingKey> => ({ key: null, lines: [text] });
  return {
    header: [
      ...wrapText(nowLine(o.status, tz, o.now, bookings, o.turn ?? null, o.mismatch, o.turns), screenTextWidth()),
      ...wrapText(`Maintenance mode: ${mode ? "on. No turns start, and bookings are cancelled as they start." : "off."}`, screenTextWidth()),
      "",
      `Bookings from ${labDay(o.from, tz)} to ${labDay(o.to - 1, tz)}`,
      `Times are in the lab's zone, ${tz}.`,
      "",
      `  ${heading}`,
    ],
    rows: [
      ...bookings.map((b, i) => ({
        key: { kind: "booking" as const, id: b.id },
        lines: [lines[i]!, fitLine(`  ${stateWords(b)} · ${b.project?.name ?? "no project"}`, rowTextWidth())],
      })),
      ...(bookings.length === 0 ? [none("No bookings in these days.")] : []),
      { key: null, lines: ["", "Maintenance blocks"] },
      ...blocks.map((b, i) => ({ key: { kind: "block" as const, id: b.id }, lines: [lines[bookings.length + i]!] })),
      ...(blocks.length === 0 ? [none("No blocks are planned.")] : []),
    ],
  };
}

/**
 * The times a block can have, on the lab's clock: today and the next 13 days, a start `now` or on a quarter hour, and an
 * end on a quarter hour up to 24 hours later. Zone offsets are whole quarter hours, so the steps hold across a clock
 * change too. `now` is the service's time.
 */
export function blockChoices(now: number, tz: string) {
  const today = labDay(now, tz);
  const quarters = (after: number, before: number): number[] => {
    const out: number[] = [];
    for (let t = (Math.floor(after / QUARTER) + 1) * QUARTER; t < before; t += QUARTER) out.push(t);
    return out;
  };
  return {
    days: Array.from({ length: 14 }, (_, i) => addDays(today, i)).map((day) => ({ label: formatDay(labInstant(day, 12 * 60, tz), tz), day })),
    starts(day: string): Array<{ label: string; at: number | "now" }> {
      const list = quarters(day === today ? now : labInstant(day, 0, tz) - 1, labInstant(addDays(day, 1), 0, tz)).map((t) => ({ label: clock(t, tz), at: t }));
      return day === today ? [{ label: "Now", at: "now" }, ...list] : list;
    },
    ends(startAt: number | "now"): Array<{ label: string; at: number }> {
      const start = startAt === "now" ? now - (now % MIN) : startAt;
      return quarters(start, start + DAY + 1).map((t) => ({ label: clockOn(t, tz, start), at: t }));
    },
  };
}

/** Whether there is still something of the booking to cancel. */
export const isLive = (b: AdminBooking): boolean => b.state === "scheduled" || b.state === "active";

/** The bookings a block would cancel, for the preview only: the service decides. One in a state not known may be among them. */
export const overlapping = (bookings: AdminBooking[], startAt: number, endAt: number): AdminBooking[] =>
  bookings.filter((b) => (isLive(b) || b.state === "unknown") && Date.parse(b.start_at) < endAt && Date.parse(b.end_at) > startAt);

export const cancelConfirm = (b: AdminBooking, tz: string): string =>
  `Cancel ${cut(b.owner.display_name)}'s booking on ${onDay(b, tz)}? They are told in the client, and the unused time is credited back.${b.state === "active" ? " Their turn ends after the handover grace." : ""}`;

/** `now` is the service's time. `several`: the machine has more than one seat, here and in the questions below. */
export const endTurnConfirm = (t: CurrentTurn, tz: string, now: number, several = false): string =>
  `End ${cut(t.holder_display_name)}'s ${TURN_KIND[t.kind]}, held since ${clockOn(Date.parse(t.started_at), tz, now)}? They are told in the client, and ${several ? "their seat" : "the machine"} passes on after the handover grace.${t.kind === "booked" ? " The rest of their booking is freed." : ""} An unattended agent is not stopped: if nobody waits, it takes ${several ? "a seat" : "the machine"} again.`;

export const maintenanceConfirm = (on: boolean, several = false): string =>
  on
    ? `Turn maintenance mode on? ${several ? "Every current turn" : "The current turn"} ends after the handover grace. A booking under way, or one that starts while the mode is on, is cancelled and its unused time is credited back. Turning it off later restores nothing.`
    : "Turn maintenance mode off? Turns and bookings start again as usual.";

/** The bookings a question lists, so that its buttons stay on screen. */
const LISTED = 5;

/** The question before a block is added, in lines of a dialog. */
export function blockConfirm(startAt: number | "now", endAt: number, overlaps: AdminBooking[], tz: string, several = false): string[] {
  const n = overlaps.length;
  const active = overlaps.filter((b) => b.state === "active").length;
  const when = startAt === "now" ? `now to ${formatDay(endAt, tz)}, ${clock(endAt, tz)}` : `${formatDay(startAt, tz)} ${times(startAt, endAt, tz)}`;
  return [
    `Block out ${when}?`,
    n === 0 ? "No bookings overlap it." : `${n === 1 ? "1 booking overlaps" : `${n} bookings overlap`} it and will be cancelled:`,
    ...overlaps.slice(0, LISTED).map((b) => `${formatDay(Date.parse(b.start_at), tz)} ${times(...spanOf(b), tz)}, ${cut(b.owner.display_name)}`),
    ...(n > LISTED ? [`and ${n - LISTED} more.`] : []),
    ...(n === 0 ? [] : [`Removing the block later does not restore ${n === 1 ? "the booking" : "them"}.`]),
    // The service cancels the overlapping bookings when the block is added, not when it starts.
    active > 1
      ? "The bookings under way are cancelled as soon as the block is added, and their turns end after the handover grace."
      : active === 1
        ? "The booking under way is cancelled as soon as the block is added, and its turn ends after the handover grace."
        : `${several ? "Every" : "A"} turn under way when it starts ends after the handover grace.`,
    ...(several && active > 0 ? ["Every other turn under way when the block starts ends after the grace too."] : []),
  ].flatMap((l) => wrapText(l, choiceTextWidth()));
}

export const removeBlockConfirm = (b: MaintenanceBlock, tz: string): string =>
  `Remove the maintenance block on ${onDay(b, tz)}? It no longer stops turns and bookings. The bookings it cancelled are not restored.`;

export const blockCreatedToast = (n: number): string => `Maintenance block added. ${n === 1 ? "1 booking was" : `${n} bookings were`} cancelled.`;

/** The other words of the Bookings screen. The harmless button of each question is the second one. */
export const ADMIN_BOOKINGS_COPY = {
  cancelTitle: "Cancel this booking?",
  cancelButtons: ["Cancel the booking", "Keep it"],
  endWhich: "End which turn?",
  endTitle: "End this turn?",
  endButtons: ["End the turn", "Keep it"],
  modeTitle: "Maintenance mode",
  modeButtons: (on: boolean) => [on ? "Turn it on" : "Turn it off", "Not now"],
  blockTitle: "Block out time",
  blockButtons: ["Block it out", "Not now"],
  removeTitle: "Remove this block?",
  removeButtons: ["Remove the block", "Keep it"],
  day: "Block out which day?",
  start: "Start at",
  end: "End at",
  noTurn: "No one holds the machine.",
  over: "This booking has ended or was cancelled, so there is nothing to cancel.",
  stateUnknown: `This client does not know the state of this booking. ${MISMATCH}`,
  removed: "This block is already removed.",
};
