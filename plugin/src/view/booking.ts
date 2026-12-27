import type { BookingRules } from "@irl/shared";
import type { BookingInfo, CalendarResponse, OwnBookingsResponse, StatusResponse } from "../core/replies";
import type { CardText } from "./cards";
import { MISMATCH } from "./greeting";
import { choiceTextWidth, screenTextWidth } from "./profile";
import { keyLines } from "./table";
import { addDays, formatDay, formatDuration, formatLabTime, formatLocalTime, labDay, labInstant, labMinuteOfDay, plural } from "./time";
import { cutName, fitLine, wrapText } from "./width";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const span = (x: { start_at: string; end_at: string }): [number, number] => [Date.parse(x.start_at), Date.parse(x.end_at)];

/** A calendar read spans at most 14 days (PA-48), so no choice is offered beyond what was read. */
export const CALENDAR_SPAN_DAYS = 14;

/** The time of a booking or of a day's cap, in words. Rounded down, so that no one is promised a minute they do not have. */
export const hoursText = (ms: number) => (ms === DAY ? "24 hours" : formatDuration(Math.floor(ms / MIN) * MIN));

/** A booking in a state of a later release counts as one that takes its time, and nothing is done with it (PA-423). */
const mayHold = (b: BookingInfo) => b.state === "scheduled" || b.state === "active" || b.state === "unknown";

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * The bookings the person can ask for (S-02, S-17, S-26): starts and ends on the steps of the lab's clock, as the
 * service checks them (PA-28), starts at least the lead time ahead, everything within the horizon and within the
 * calendar read from `now`, overlapping no own booking or maintenance block and fewer bookings of others than there are
 * seats (S-21), and each day's part within that day's cap left from `own.cap`. The client only offers choices: the service decides (section 4.5). `left(day)` is the cap left
 * on a lab day.
 */
export function bookingChoices(now: number, tz: string, rules: BookingRules, own: OwnBookingsResponse, cal: CalendarResponse) {
  const limit = now + Math.min(rules.horizon_days, CALENDAR_SPAN_DAYS) * DAY;
  const held = cal.bookings.filter(mayHold);
  const busy = [...held.filter((b) => b.yours), ...cal.blocks].map(span);
  const others = held.filter((b) => !b.yours).map(span);
  const free = (from: number, to: number) => {
    const meets = ([s, e]: [number, number]) => e > from && s < to;
    return !busy.some(meets) && others.filter(meets).length < (rules.capacity ?? 1);
  };
  const capLeft = new Map(own.cap.map((c) => [c.day, c.cap_ms - c.charged_ms]));
  const left = (day: string) => capLeft.get(day) ?? rules.daily_cap_minutes * MIN;

  // Every instant on a step of the lab's wall clock, from now to the limit, with its lab day. Zone offsets are whole
  // quarter hours, so the instants on a lattice of gcd(step, 15) minutes hold every wall time on a step, on days of a
  // clock change too.
  const lattice = gcd(rules.step_minutes, 15) * MIN;
  const steps: number[] = [];
  for (let t = Math.ceil(now / lattice) * lattice; t <= limit; t += lattice) if (labMinuteOfDay(t, tz) % rules.step_minutes === 0) steps.push(t);
  const dayOf = steps.map((t) => labDay(t, tz));
  const index = new Map(steps.map((t, i) => [t, i]));

  /** The step from `steps[j - 1]` to `steps[j]` by lab day: split at the later day's start when it crosses one, as the service charges it. */
  function pieces(j: number): Array<[string, number]> {
    const from = steps[j - 1]!;
    const end = steps[j]!;
    if (dayOf[j - 1] === dayOf[j]) return [[dayOf[j]!, end - from]];
    const midnight = labInstant(dayOf[j]!, 0, tz);
    return [
      [dayOf[j - 1]!, midnight - from],
      [dayOf[j]!, end - midnight],
    ];
  }
  /** Whether the step ending at `steps[j]` is free and fits each day's cap left, with `used` already charged. */
  function fits(j: number, used: Map<string, number>): boolean {
    return free(steps[j - 1]!, steps[j]!) && pieces(j).every(([day, ms]) => (used.get(day) ?? 0) + ms <= left(day));
  }

  /** The ends after `start`, step by step, until a step is taken, past the limit or over a day's cap. */
  function ends(start: number): number[] {
    const out: number[] = [];
    const used = new Map<string, number>();
    const i = index.get(start);
    if (i === undefined) return out;
    for (let j = i + 1; j < steps.length && fits(j, used); j++) {
      for (const [day, ms] of pieces(j)) used.set(day, (used.get(day) ?? 0) + ms);
      out.push(steps[j]!);
    }
    return out;
  }
  // A start needs only its first step: free, within the limit and within the cap.
  const startable = steps.map((t, i) => t >= now + rules.lead_minutes * MIN && i + 1 < steps.length && fits(i + 1, new Map()));
  const starts = (day: string): number[] => steps.filter((_, i) => startable[i] && dayOf[i] === day);
  const days = [...new Set(dayOf.filter((_, i) => startable[i]))];
  return { days, starts, ends, left };
}

/** "Mon 14 4:00 PM to 5:00 PM", the end's day named when it differs. */
const when = (start: number, end: number, tz: string) => `${formatDay(start, tz)} ${formatLocalTime(start, tz)} to ${formatLabTime(end, tz, start)}`;

/**
 * `/book`'s question before it books, with the part of each lab day it uses against that day's cap left (S-02).
 * "Book" is selected first: the booking can be cancelled. `startWithin` is S-04's time in minutes, when the service names it.
 */
export function bookConfirm(start: number, end: number, tz: string, project: string | null, left: (day: string) => number, startWithin?: number): CardText {
  const parts: Array<[string, number]> = [];
  for (let from = start; from < end; ) {
    const day = labDay(from, tz);
    // Never stuck, even if the next day's start were not after `from`.
    const next = Math.min(end, Math.max(from + MIN, labInstant(addDays(day, 1), 0, tz)));
    parts.push([day, next - from]);
    from = next;
  }
  const uses =
    parts.length === 1
      ? `This uses ${hoursText(end - start)} of your ${hoursText(left(parts[0]![0]))} left that day.`
      : `This uses ${parts.map(([d, ms]) => `${hoursText(ms)} of your ${hoursText(left(d))} left on ${formatDay(labInstant(d, 12 * 60, tz), tz)}`).join(" and ")}.`;
  const text = `Book ${when(start, end, tz)}${project === null ? "" : ` for ${project}`}? ${uses}${
    startWithin === undefined ? "" : ` When it starts, send a prompt or press I'm here within ${plural(startWithin, "minute")}, or you lose it.`
  }`;
  return { title: "Book the machine", lines: wrapText(text, choiceTextWidth()), buttons: ["Book", "Not now"] };
}

/** The person's bookings that have not ended, soonest first. */
export function upcoming(own: OwnBookingsResponse, now: number): BookingInfo[] {
  return own.bookings.filter((b) => mayHold(b) && Date.parse(b.end_at) > now).toSorted((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
}

/** The person's booking that holds the time now, which `/extend` extends, or else one in an unknown state, which it does not. */
export function runningBooking(own: OwnBookingsResponse, now: number): BookingInfo | null {
  const covering = upcoming(own, now).filter((b) => Date.parse(b.start_at) <= now);
  return covering.find((b) => b.state !== "unknown") ?? covering[0] ?? null;
}

export const BOOK_KEYS = ["Up and Down: select", "b: book", "c: cancel it", "r: refresh", "Escape: back"] as const;

/** `/book`: the person's upcoming bookings, the `selected` one marked with `>`. */
export function bookScreen(list: BookingInfo[], tz: string, selected: number): string[] {
  const rows = list.map((b, i) => {
    const [start, end] = span(b);
    const text = `${i === selected ? ">" : " "} ${formatDay(start, tz)}  ${formatLocalTime(start, tz)} to ${formatLabTime(end, tz, start)}`;
    return fitLine(`${text}${b.state === "active" ? " · running" : b.state === "unknown" ? " · state not known" : ""}${b.project ? ` · ${b.project.name}` : ""}`, screenTextWidth());
  });
  return [
    ...wrapText(`Your bookings · times in the lab's zone, ${tz}`, screenTextWidth()),
    "",
    ...(rows.length > 0 ? rows : ["You have no bookings coming up."]),
    "",
    ...keyLines([...BOOK_KEYS]),
  ];
}

/** The question before a booking is cancelled. "Keep it" is selected first (PA-108). */
export function cancelText(b: BookingInfo, tz: string): CardText {
  const [start, end] = span(b);
  return { title: "Cancel this booking?", lines: wrapText(when(start, end, tz), choiceTextWidth()), buttons: ["Cancel the booking", "Keep it"] };
}

/** `/release`'s question (S-05, PA-98). "Keep it" is selected first. */
export function releaseText(kind: NonNullable<StatusResponse["your_turn"]>["kind"]): CardText {
  return { title: "End your turn now?", lines: kind === "booked" ? ["The rest of your booking is freed."] : [], buttons: ["End my turn", "Keep it"] };
}

/** `/extend`'s end times (PA-98), each with the time it adds to the booking that ends at `currentEnd`. */
export function extendOptions(ends: number[], tz: string, currentEnd: number) {
  return ends.map((e) => ({ title: formatLabTime(e, tz, currentEnd), value: e, description: `${hoursText(e - currentEnd)} more` }));
}

/** Why no later end can be offered for the booking that ends at `end`: what stands in its next step, as the service checks it. */
export function cannotExtend(end: number, left: (day: string) => number, cal: CalendarResponse): string {
  const next = end + cal.rules.step_minutes * MIN;
  const inStep = (x: { start_at: string; end_at: string }) => Date.parse(x.start_at) < next && Date.parse(x.end_at) > end;
  const after = cal.bookings.filter((x) => mayHold(x) && inStep(x));
  const seats = cal.rules.capacity ?? 1;
  const b = seats > 1 ? after.find((x) => x.yours) : after[0];
  const day = labDay(end, cal.time_zone);
  const why = b
    ? b.yours
      ? "your next booking comes right after it"
      : `${cutName(b.owner.display_name)} has booked the time after it`
    : seats > 1 && after.length >= seats
      ? `all ${seats} seats are booked after it`
      : cal.blocks.some(inStep)
        ? "there is maintenance after it"
        : left(day) < next - end
          ? `you have ${left(day) > 0 ? `only ${hoursText(left(day))}` : "no time"} left to book on ${formatDay(end, cal.time_zone)}`
          : "no later end can be booked";
  return `Your booking cannot be extended: ${why}.`;
}

/** The copy of `/book`, `/extend` and `/release` that the plan does not pin. */
export const BOOKING_COPY = {
  day: "Book which day?",
  start: "Start at",
  end: "End at",
  project: "For which project?",
  noProject: "No project",
  extend: "Extend your booking until",
  noRunning: "You have no booking running to extend.",
  nothingToBook: "Nothing can be booked within the booking horizon.",
  nothingOnDay: "Nothing can be booked on that day.",
  notHolding: "You do not hold the machine.",
  otherTurn: "Another turn of yours has begun since you were asked, so nothing was ended.",
  holdingUnknown: "The lab service cannot be reached, or you are not signed in. Your turn, if you have one, has not been released.",
  notReleased: "Your turn, if you have one, has not been released.",
  stateUnknown: `This client does not know the state of this booking, so it was left as it is. ${MISMATCH}`,
  cancelled: "Your booking is cancelled.",
  booked: (start: number, end: number, tz: string) => `Booked: ${when(start, end, tz)}.`,
  extended: (end: number, tz: string, now: number) => `Your booking now ends at ${formatLabTime(end, tz, now)}.`,
  reading: "Reading the calendar…",
  busy: "Your last booking request is still under way. Try again in a moment.",
  notReady: "Your account is not known yet, so nothing was asked. Try again in a moment.",
  interrupted: "Another dialog opened, so your bookings are unchanged. Close it, then try again.",
  dayLeft: (ms: number) => `${hoursText(ms)} left`,
} as const;
