import { covers, expectedFreeAt, nextAction, phaseOf, type MachineAction, type MachineView, type ViewBooking, type ViewHandover, type ViewQueueEntry, type ViewTurn } from "./machine";

type LabBooking = ViewBooking & { createdAt: number };

/** The whole machine: what every seat shares, and what is laid out over the seats. `turns` has the longest first. */
export interface LabView extends Omit<MachineView, "turn" | "handover" | "bookings"> {
  capacity: number;
  bookings: LabBooking[];
  turns: ViewTurn[];
  handovers: ViewHandover[];
}

interface Seat {
  turn: ViewTurn | null;
  handover: ViewHandover | null;
  bookings: Set<LabBooking>;
  queue: Set<ViewQueueEntry>;
}

/** The seats by the numbers that `rank` gives, compared one after the other. Seats that tie keep their order. */
const byRank = (seats: Seat[], rank: (s: Seat) => number[]): Seat[] =>
  seats
    .map((seat) => ({ seat, r: rank(seat) }))
    .sort((a, b) => a.r.map((n, i) => n - b.r[i]!).find((d) => d !== 0) ?? 0)
    .map((x) => x.seat);

/**
 * One view for each seat (S-21), computed anew on every pass, so that no seat is stored. Each open turn, and each grace
 * after one, has a seat of its own, and bookings and waiting people are laid over the seats. With one seat everything is
 * on it.
 */
export function layOut(lab: LabView): MachineView[] {
  const { capacity, turns, handovers, bookings, queue, ...shared } = lab;
  const { now, d } = shared;
  const seat = (turn: ViewTurn | null, handover: ViewHandover | null): Seat => ({ turn, handover, bookings: new Set(), queue: new Set() });
  const seats = [...turns.map((t) => seat(t, null)), ...handovers.map((h) => seat(null, h))];
  // PA-499: after the capacity was lowered, this many seats must end before one is free, so the first booking and the first
  // waiting person that need one are laid on that many more.
  const over = Math.max(0, seats.length - capacity);
  while (seats.length < capacity) seats.push(seat(null, null));
  const ownSeat = (userId: number) => seats.find((s) => (s.turn ?? s.handover)?.holderUserId === userId);

  // PA-495: bookings under way and those of people with a seat go first, on that seat. The others follow in the order of
  // their starts, each on a seat that no booking has at its start, which there always is while no more bookings overlap
  // than there are seats.
  const order = (b: ViewBooking) => (b.state === "active" ? 0 : ownSeat(b.ownerUserId) ? 1 : 2);
  let more = over;
  for (const b of bookings.toSorted((x, y) => order(x) - order(y))) {
    const own = ownSeat(b.ownerUserId);
    if (own) {
      own.bookings.add(b);
      continue;
    }
    // PA-496: a walk-up that began once the booking's first warning was due took the seat kept for it, and was told so.
    const warnedAt = b.startAt - Math.max(0, ...d.bookingWarningsMs);
    const newcomer = (t: ViewTurn) => t.startedAt > warnedAt;
    const ranked = byRank(seats, (s) => {
      const laid = [...s.bookings];
      const kind = s.turn === null ? (s.handover === null ? 0 : 1) : s.turn.kind === "booked" ? 4 : newcomer(s.turn) ? 2 : 3;
      return [
        Number(laid.some((x) => covers(x, b.startAt))),
        // A turn whose holder has a later booking of their own is spared, but not a newcomer's, nor the grace after it. A
        // booking made after the warning spares nobody, because the end would pass to someone who was not warned.
        Number(kind > 2 && laid.some((x) => x.createdAt < warnedAt && x.startAt < b.endAt && b.startAt < x.endAt)),
        kind,
        // Of several newcomers the last one took the seat.
        kind === 2 ? -s.turn!.startedAt : 0,
      ];
    });
    for (const s of ranked.slice(0, 1 + more)) s.bookings.add(b);
    more = 0;
  }

  /** When the bookings on the seat that follow each other without a gap end, from the one under way or the first one not over. */
  const bookedUntil = (s: Seat) => {
    const [first, ...rest] = bookings.filter((b) => s.bookings.has(b) && (b.state === "active" || b.endAt > now));
    return rest.reduce((end, b) => (b.startAt === end ? b.endAt : end), first?.endAt ?? now);
  };
  // PA-497: in the order of the queue, but people already offered a seat keep it. Each gets a free seat, one in its grace, or
  // the one that is free first: a walk-up at its S-08 limit, or a seat whose bookings end, those that take a walk-up's seat
  // before its limit included.
  more = over;
  for (const e of queue.toSorted((a, b) => Number(a.offeredAt === null) - Number(b.offeredAt === null))) {
    const own = ownSeat(e.userId) ?? seats.find((s) => [...s.bookings].some((b) => b.ownerUserId === e.userId && b.state === "scheduled" && covers(b, now)));
    if (own) {
      own.queue.add(e);
      continue;
    }
    const ranked = byRank(seats, (s) => {
      // Outages move the limit (S-22), and no booking.
      const limitAt = s.turn ? now + d.queueTurnMs - shared.elapsed(Math.max(s.turn.startedAt, e.joinedAt)) : now;
      const booked = s.turn?.kind === "booked" || [...s.bookings].some((b) => b.state === "scheduled" && b.startAt <= limitAt && b.endAt > now);
      return [s.queue.size, booked || s.turn ? 2 : s.handover ? 1 : 0, booked ? bookedUntil(s) : limitAt];
    });
    for (const s of ranked.slice(0, 1 + more)) s.queue.add(e);
    more = 0;
  }

  return seats.map((s) => ({
    ...shared,
    turn: s.turn,
    handover: s.handover,
    bookings: bookings.filter((b) => s.bookings.has(b)),
    queue: queue.filter((e) => s.queue.has(e)),
  }));
}

/**
 * PA-34: an offer whose seat is gone, because a booking took it or the capacity was lowered. The person keeps their place.
 * An entry of a seat's own holder is no offer but a row left behind (PA-435).
 */
export function lostOffer(seats: MachineView[]): MachineAction | null {
  for (const v of seats) {
    const offered = v.queue.filter((e) => e.offeredAt !== null);
    const held = v.turn ?? v.handover;
    const lost = held ? offered.find((e) => e.userId !== held.holderUserId) : offered[1];
    if (lost) return { type: "withdraw_offer", entryId: lost.id };
  }
  return null;
}

/**
 * The first due transition of any seat. Of several ends, the earliest dated one happened first (F-3) and can spare another
 * turn. At one instant a booking first takes the seat of the person it warned, then other turns end, and then turns go on.
 */
export function nextSeatAction(seats: MachineView[]): MachineAction | null {
  const rank = (a: MachineAction) => ("at" in a ? (a.at ?? -Infinity) : -Infinity);
  const tie = (a: MachineAction) => (a.type !== "end_turn" ? 2 : a.reason === "booking_starting" ? 0 : 1);
  const sooner = (a: MachineAction, b: MachineAction) => rank(a) < rank(b) || (rank(a) === rank(b) && tie(a) < tie(b));
  return seats.map(nextAction).reduce((first, a) => (a !== null && (first === null || sooner(a, first)) ? a : first), null);
}

/**
 * PA-501: the seat that a person's requests, status and refusals are about: the one they have, one kept for them, a free
 * one, the one they wait for, or else the one expected to be free first.
 */
export function seatFor(seats: MachineView[], userId: number): MachineView {
  const known =
    seats.find((v) => (v.turn ?? v.handover)?.holderUserId === userId) ??
    seats.find((v) => v.bookings.some((b) => b.state === "scheduled" && b.ownerUserId === userId && covers(b, v.now))) ??
    seats.find((v) => v.queue.some((e) => e.userId === userId && e.offeredAt !== null)) ??
    seats.find((v) => ["free", "maintenance"].includes(phaseOf(v))) ??
    seats.find((v) => v.queue.some((e) => e.userId === userId));
  if (known) return known;
  // The end of a grace frees no seat that someone waits for or has booked.
  const ends = seats.filter((v) => v.turn !== null || (v.handover !== null && v.queue.length === 0 && !v.bookings.some((b) => covers(b, v.now))));
  const freeAt = (v: MachineView) => expectedFreeAt(v).at ?? Infinity;
  return (ends.length > 0 ? ends : seats).reduce((a, b) => (freeAt(b) < freeAt(a) ? b : a));
}
