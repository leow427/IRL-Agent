import { isKnown, type StatusResponse } from "../core/replies";
import { MISMATCH } from "./greeting";
import { screenTextWidth } from "./profile";
import { seatsOf } from "./status-line";
import { formatLabTime } from "./time";
import { cutName, fitLine, wrapText } from "./width";

/** With several seats: how many are in use, a line for each holder, and who the seat that the status describes waits for. */
function seatLines(s: StatusResponse, now: number): string[] | null {
  const seats = seatsOf(s);
  const m = s.machine;
  if (seats === null || m.phase === "maintenance") return null;
  const time = (iso: string) => formatLabTime(Date.parse(iso), s.time_zone, now);
  const list = seats.holders.map((h) => {
    const until = h.free_at === null ? "" : ` until ${time(h.free_at)}${h.free_at_may_move ? " or later" : ""}`;
    return `  ${cutName(h.display_name)}${h.you ? " (you)" : ""}${h.kind === "booked" ? ", booked" : ""}${until}`;
  });
  const waits = (): string[] => {
    if (m.holder !== null) return [];
    if (!isKnown(s)) return [`What the machine does is not known. ${MISMATCH}`];
    if (m.offer !== null) return [`A seat is offered to ${m.offer.to_you ? "you" : cutName(m.offer.display_name)}.`];
    if (m.reserved !== null) return [`A seat is reserved for ${m.reserved.yours ? "you" : cutName(m.reserved.owner.display_name)} until ${time(m.reserved.end_at)}.`];
    return m.phase === "handover" ? ["A seat is changing hands."] : [];
  };
  return [`${seats.text}${list.length > 0 ? ":" : "."}`, ...list, ...waits()];
}

/** Who holds the machine, or who it waits for, in words. */
function holderLine(s: StatusResponse, now: number): string {
  const m = s.machine;
  const time = (iso: string) => formatLabTime(Date.parse(iso), s.time_zone, now);
  const until = m.free_at === null ? "" : ` until ${time(m.free_at)}${m.free_at_may_move ? " or later" : ""}`;
  if (m.phase === "maintenance") return "The machine is down for maintenance.";
  if (m.held_by_you) return `You hold the machine${m.turn?.kind === "booked" ? ", booked" : ""}${until}.`;
  if (m.holder !== null) return `${cutName(m.holder.display_name)} holds the machine${until}.`;
  if (!isKnown(s)) return `What the machine does is not known. ${MISMATCH}`;
  if (m.offer !== null) return `The machine is offered to ${m.offer.to_you ? "you" : cutName(m.offer.display_name)}.`;
  if (m.reserved !== null) return `The machine is reserved for ${m.reserved.yours ? "you" : cutName(m.reserved.owner.display_name)} until ${time(m.reserved.end_at)}.`;
  if (m.phase === "handover") return "The machine is changing hands.";
  return "Nobody holds the machine.";
}

/**
 * `/queue` (S-18, S-19): who holds the machine, who waits with their positions, and what is booked next, from the
 * status the service sends. `j` joins and `l` leaves, offered only when they apply. Names are cut, as the status line
 * cuts them, so the words and times after a name stay on screen.
 */
export function queueScreen(s: StatusResponse | null, now: number, mismatch = false): string[] {
  if (s === null) {
    const why = mismatch ? `The queue cannot be shown. ${MISMATCH}` : "The queue cannot be shown: the lab service cannot be reached, or you are not signed in.";
    return [...wrapText(why, screenTextWidth()), "", "Escape: back"];
  }
  const time = (iso: string) => formatLabTime(Date.parse(iso), s.time_zone, now);
  const { entries, your_position } = s.queue;
  const next = s.next_booking;
  const lines = [
    `The machine and its queue · times in the lab's zone, ${s.time_zone}`,
    "",
    ...(seatLines(s, now) ?? [holderLine(s, now)]).flatMap((l) => wrapText(l, screenTextWidth())),
    "",
    ...(entries.length === 0
      ? ["Nobody is waiting."]
      : ["Waiting:", ...entries.map((e) => `  ${e.position}. ${cutName(e.display_name)}${e.you ? " (you)" : ""}${e.offered ? " · offered now" : ""}`)]),
    "",
    next === null ? "Nothing is booked next." : `Booked next: ${next.yours ? "you" : cutName(next.owner.display_name)}, ${time(next.start_at)} to ${time(next.end_at)}.`,
    "",
    your_position !== null ? "l: leave the queue · Escape: back" : s.machine.held_by_you || !isKnown(s) ? "Escape: back" : "j: join the queue · Escape: back",
  ];
  return lines.map((l) => fitLine(l, screenTextWidth()));
}
