import type { BookingRules, Card, StatusResponse } from "@irl/shared";
import { sharingOf, type ServiceContext } from "../context";
import { unreadAlerts } from "../ops/alerts";
import type { Settings } from "../settings";
import { getUser } from "../identity/users";
import { deadlines, expectedFreeAt, freeAtFor, reservedBooking, stillHere } from "./machine";
import { layOut, seatFor } from "./seats";
import type { TurnKind } from "./types";

const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

/** The rules the client offers its choices within (PA-98); the service still decides. */
export const bookingRules = (s: Settings): BookingRules => ({
  step_minutes: s.get("booking.step_minutes"),
  lead_minutes: s.get("booking.lead_minutes"),
  horizon_days: s.get("booking.horizon_days"),
  daily_cap_minutes: s.get("booking.daily_cap_minutes"),
  quiet_release_minutes: s.get("booking.quiet_release_minutes"),
  still_there_lead_minutes: s.get("booking.still_there_lead_minutes"),
  no_show_minutes: s.get("booking.no_show_minutes"),
  capacity: s.get("machine.capacity"),
});

/**
 * S-19 and section 4.6, read from the scheduler's view as it stands: callers reconcile first (A-4). Names are the only
 * detail of another person it carries. All but `capacity`, `holders`, the queue and the next booking is about the person's
 * seat (PA-501), so that a client that knows only one holder tells its person what counts for them.
 */
export function buildStatus(ctx: ServiceContext, userId: number): StatusResponse {
  const { scheduler, model } = sharingOf(ctx);
  const lab = scheduler.lab();
  const seats = layOut(lab);
  const v = seatFor(seats, userId);
  const dl = deadlines(v);
  const names = new Map<number, string>();
  const nameOf = (id: number) => {
    if (!names.has(id)) names.set(id, getUser(ctx.db, id)!.display_name);
    return names.get(id)!;
  };
  const turn = v.turn;
  const mine = turn?.holderUserId === userId ? turn : null;
  const free = freeAtFor(seats, v, userId);
  const place = lab.queue.findIndex((q) => q.userId === userId);
  const offer = v.queue.find((q) => q.offeredAt !== null);
  const reserved = dl.phase === "reserved" ? reservedBooking(v) : null;
  const block = v.blocks.find((b) => b.startAt <= v.now && v.now < b.endAt) ?? null;
  // The view starts a block at its creation if later (PA-41); status shows the stored minute, as the admin calendar does.
  const storedStartAt = (id: number) => ctx.db.get<{ start_at: number }>("SELECT start_at FROM maintenance_blocks WHERE id = ?", id)!.start_at;
  const next = lab.bookings.find((b) => b.state === "scheduled" && b.startAt > v.now) ?? null;
  const last = ctx.db.get<{ kind: TurnKind; ended_at: number; end_reason: string }>(
    "SELECT kind, ended_at, end_reason FROM turns WHERE holder_user_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC, id DESC LIMIT 1",
    userId,
  );

  const cards: Card[] = [];
  if (mine && scheduler.cardShowing(v)) cards.push({ type: "still_there", release_at: isoOrNull(dl.quietReleaseAt) });
  // S-12: the warnings already due, as the stream sent them. A client from before PA-423 cannot read a status with a kind it
  // does not know, whereas it drops such an event alone, so people waiting are told by the event only (PA-432).
  const kind = dl.endKind;
  if (mine && kind !== null && kind !== "queue") {
    dl.warningsAt.forEach((at, i) => {
      if (at <= v.now) cards.push({ type: "booking_warning", starts_at: iso(dl.turnHardEnd!), minutes_before: v.d.bookingWarningsMs[i]! / 60_000, kind });
    });
  }

  return {
    machine: {
      state: turn ? "held" : "free",
      held_by_you: mine !== null,
      holder: turn ? { display_name: nameOf(turn.holderUserId) } : null,
      turn: turn ? { kind: turn.kind, started_at: iso(turn.startedAt) } : null,
      phase: dl.phase,
      agents_may_resume: dl.phase === "free" && scheduler.agentsMayResume(),
      free_at: isoOrNull(free.at),
      free_at_may_move: free.mayMove,
      handover_until: isoOrNull(dl.handoverUntil),
      offer: offer ? { to_you: offer.userId === userId, display_name: nameOf(offer.userId), expires_at: isoOrNull(dl.offerExpiresAt) } : null,
      reserved: reserved && {
        booking_id: reserved.id,
        owner: { display_name: nameOf(reserved.ownerUserId) },
        yours: reserved.ownerUserId === userId,
        no_show_at: isoOrNull(dl.noShowAt),
        end_at: iso(reserved.endAt),
      },
      capacity: lab.capacity,
      holders: seats.flatMap((s) => {
        const t = s.turn;
        if (!t) return [];
        const { at, mayMove } = expectedFreeAt(s);
        return [{ display_name: nameOf(t.holderUserId), you: t.holderUserId === userId, kind: t.kind, started_at: iso(t.startedAt), free_at: isoOrNull(at), free_at_may_move: mayMove }];
      }),
    },
    model: { name: ctx.config.model.public_name, available: model.available() },
    timers_paused: v.paused,
    maintenance: { mode: v.maintenanceMode, block: block && { id: block.id, start_at: iso(storedStartAt(block.id)), end_at: iso(block.endAt) } },
    your_turn: mine && {
      kind: mine.kind,
      ends_at: isoOrNull(dl.turnHardEnd),
      limit_at: isoOrNull(dl.limitAt),
      quiet_release_at: isoOrNull(dl.quietReleaseAt),
      still_here: stillHere(mine),
    },
    cards,
    queue: {
      entries: lab.queue.map((q, i) => ({ position: i + 1, display_name: nameOf(q.userId), you: q.userId === userId, offered: q.offeredAt !== null })),
      your_position: place === -1 ? null : place + 1,
    },
    next_booking: next && { id: next.id, owner: { display_name: nameOf(next.ownerUserId) }, yours: next.ownerUserId === userId, start_at: iso(next.startAt), end_at: iso(next.endAt) },
    your_last_turn: last ? { kind: last.kind, ended_at: iso(last.ended_at), reason: last.end_reason } : null,
    time_zone: ctx.config.lab_time_zone,
    now: iso(v.now),
    rules: bookingRules(ctx.settings),
    alerts: getUser(ctx.db, userId)?.role === "admin" ? unreadAlerts(ctx.db) : null,
  };
}
