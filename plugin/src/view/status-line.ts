import { isKnown, type StatusResponse } from "../core/replies";
import type { ClientState } from "../core/store";
import { unreadAlerts } from "./admin";
import { formatCountdown, formatLabTime } from "./time";
import { cutName, fitLine, widthOf } from "./width";

/** PA-76: no status line is longer than this. */
export const STATUS_LINE_WIDTH = 78;

const CONNECTING = "IRL · connecting to the lab service";
const MISMATCHED = "IRL · client and service versions do not match · run irl-update";

function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
}

/** Everyone who holds a seat and the number of seats, or null when the machine has one (S-21). */
export function seatsOf(s: StatusResponse) {
  const { capacity = 1, holders = [] } = s.machine;
  // More people than seats after an admin took seats away (PA-499).
  const text = holders.length > capacity ? `${holders.length} people on ${capacity} seats` : `${holders.length} of ${capacity} seats in use`;
  return capacity > 1 ? { capacity, holders, text } : null;
}

/**
 * The status line (section 4.6, the Status line copy table of PA-76): the first matching row wins. Times are in the
 * lab's zone from `status.time_zone`, and countdowns run against `now`. An admin's unread alerts end it when the whole
 * row still fits (PA-330).
 */
export function statusLine(s: ClientState, ui: { modelIsIrl: boolean; modelLabel: string }, now: number): string {
  const n = unreadAlerts(s);
  const alerts = ` · ${n} ${n === 1 ? "alert" : "alerts"}`;
  const text = line(s, ui, now, STATUS_LINE_WIDTH - (n > 0 ? widthOf(alerts) : 0));
  const counted = text + alerts;
  return n > 0 && widthOf(counted) <= STATUS_LINE_WIDTH ? fitLine(counted, STATUS_LINE_WIDTH) : fitLine(text, STATUS_LINE_WIDTH);
}

/**
 * The line `irl run` prints while its request waits in the queue: the status line as a person outside the queue sees
 * it, which says who has the machine or that every seat is taken, with the place in line, or that the status cannot be
 * read (PA-423). Null while no request waits.
 */
export function waitLine(s: ClientState, now: number): string | null {
  if (s.service === "mismatch" && s.hold?.mode === "waiting") return MISMATCHED;
  const place = s.status?.queue.your_position ?? null;
  if (!s.status || place === null || s.hold?.mode !== "waiting" || s.status.machine.offer?.to_you) return null;
  const outside = { ...s, status: { ...s.status, queue: { ...s.status.queue, your_position: null } } };
  const inLine = ` · you're ${ordinal(place)} in line`;
  return line(outside, { modelIsIrl: true, modelLabel: "" }, now, STATUS_LINE_WIDTH - widthOf(inLine)) + inLine;
}

/** `room`: the columns that the parts about several seats may fill. */
function line(s: ClientState, ui: { modelIsIrl: boolean; modelLabel: string }, now: number, room: number): string {
  if (!ui.modelIsIrl) return `IRL · not in use · ${cutName(ui.modelLabel, 41)} has its own terms`;
  switch (s.service) {
    case "not_started":
      return "IRL · not started by the irl command";
    case "connecting":
      return CONNECTING;
    case "signed_out":
      return "IRL · not signed in · send a message to sign in";
    case "client_too_old":
      return "IRL · update needed · start irl again or run irl-update";
    case "unreachable":
      return "IRL · cannot reach the lab service · retrying";
    case "mismatch":
      return MISMATCHED;
    case "certificate":
      return "IRL · the lab's certificate was not accepted · retrying";
  }
  // A paused agent does not wake on an offer (PA-105), so the line names the offer to its person.
  const offered = s.status !== null && isKnown(s.status) && s.status.machine.offer?.to_you === true;
  if (s.hold?.mode === "paused" && !offered) return "IRL · paused · your turn ended · press Enter to rejoin";
  // In contact, but the first status has not arrived yet.
  const st = s.status;
  if (!st) return CONNECTING;
  const m = st.machine;
  const at = (iso: string) => formatLabTime(Date.parse(iso), st.time_zone, now);
  const left = (iso: string) => formatCountdown(Date.parse(iso) - now);

  const seats = seatsOf(st);
  const add = (text: string, more: string | null | undefined) => (more && widthOf(`${text} · ${more}`) <= room ? `${text} · ${more}` : text);
  const withSeats = (text: string) => add(text, seats?.text);

  if (m.phase === "maintenance") {
    // PA-108: the service's free_at runs through back-to-back blocks, and is null while the switch is on.
    return m.free_at ? `IRL · maintenance until ${at(m.free_at)}` : "IRL · maintenance";
  }
  if (!st.model.available) return "IRL · model is loading or down · timers paused";

  // Deadlines that pause are null while the timers are paused (S-22): those lines drop the time.
  const turn = st.your_turn;
  if (turn?.kind === "booked") return withSeats(turn.ends_at ? `IRL · yours, booked until ${at(turn.ends_at)}` : "IRL · yours, booked");
  if (turn) {
    const n = st.queue.entries.filter((e) => !e.you).length;
    const who = `IRL · yours · ${n} ${n === 1 ? "person" : "people"} waiting`;
    // With several seats a waiting person limits one turn, which need not be this one.
    if (n > 0 && (!seats || turn.limit_at)) return withSeats(m.free_at ? `${who}, ${left(m.free_at)} left` : who);
    // A walk-up turn's hard end is the next start of a booking or a maintenance block (PA-108).
    // The service skips the holder's own bookings there, so an own booking can start before it (PA-108).
    if (turn.ends_at) {
      const end = Date.parse(turn.ends_at);
      const next = st.next_booking === null ? Infinity : Date.parse(st.next_booking.start_at);
      if (next === end) return withSeats(`IRL · yours until ${at(turn.ends_at)} · booked next`);
      if (next > end) return withSeats(`IRL · yours until ${at(turn.ends_at)} · maintenance next`);
      return withSeats(`IRL · yours until ${at(turn.ends_at)}`);
    }
    return withSeats(n > 0 ? who : "IRL · yours · nobody waiting");
  }
  const inUse = () => {
    const until = m.free_at ? ` until ${at(m.free_at)}${m.free_at_may_move ? " or later" : ""}` : "";
    const place = st.queue.your_position;
    if (seats) {
      // A seat kept for someone, or changing hands, is taken without being in use.
      const all = `IRL · all ${seats.capacity} seats ${seats.holders.length >= seats.capacity ? "in use" : "taken"}${until}`;
      return place === null ? all : `${all} · you're ${ordinal(place)} in line`;
    }
    if (place !== null) return `IRL · in use${until} · you're ${ordinal(place)} in line`;
    return `IRL · in use by ${cutName(m.holder?.display_name ?? "someone")}${until}`;
  };
  // PA-423: in a state of a later release the machine is not called free, and nothing is offered.
  if (m.phase === "unknown" || m.state === "unknown") return m.state === "held" ? inUse() : MISMATCHED;
  if (m.offer?.to_you) return m.offer.expires_at ? `IRL · yours to start · ${left(m.offer.expires_at)} left to claim` : "IRL · yours to start";
  if (m.reserved?.yours) {
    return m.reserved.no_show_at ? `IRL · your booking is ready · ${left(m.reserved.no_show_at)} left to start` : "IRL · your booking is ready";
  }
  if (m.offer) {
    const offered = `IRL · ${seats ? "a seat is " : ""}offered to ${cutName(m.offer.display_name)}`;
    const place = st.queue.your_position;
    return place === null ? offered : `${offered} · you're ${ordinal(place)} in line`;
  }
  if (m.phase === "handover") {
    const changing = `IRL · ${seats ? "a seat is " : ""}changing hands`;
    if (!m.handover_until) return withSeats(changing);
    return withSeats(`${changing} · ready in ${Math.max(0, Math.ceil((Date.parse(m.handover_until) - now) / 1000))} s`);
  }
  if (m.state === "held" || (seats && m.reserved)) return inUse();
  if (m.reserved) return `IRL · reserved for ${cutName(m.reserved.owner.display_name)} until ${at(m.reserved.end_at)}`;
  // Another seat may be booked now, so this says when the next booking starts, not that nothing is booked until then.
  if (seats) return add(`IRL · free · ${seats.text}`, st.next_booking && `next booking ${at(st.next_booking.start_at)}`);
  if (st.next_booking) return `IRL · free · nothing booked until ${at(st.next_booking.start_at)}`;
  return "IRL · free · nothing booked";
}
