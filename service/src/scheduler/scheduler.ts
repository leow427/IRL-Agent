import type { NotifyEvent } from "@irl/shared";
import type { TimerId } from "../clock";
import type { ServiceContext } from "../context";
import { ApiError } from "../errors";
import { deadlines, nextAction, nextWake, phaseOf, type Deadlines, type MachineAction, type MachineView, type Phase, type ViewHandover } from "./machine";
import type { PauseLedger } from "./pause";
import { deleteQueueEntry, insertQueueEntry, listQueue, setOffer, touchQueueEntry } from "./queue";
import { createSharingRules } from "./rules";
import { readDurations } from "./setting-constraints";
import { NO_HANDOVER_REASONS, type AdmissionRule, type Turn } from "./types";
import type { TurnEngine } from "./turns";

/** Bun and Node.js fire a longer setTimeout almost at once (Review Focus 1). */
export const MAX_TIMER_MS = 2_147_483_647;
export const RECONCILE_STEP_LIMIT = 50;

export type SchedulerEvent = { type: "changed" } | { type: "notify"; userId: number; event: NotifyEvent };

/** Tasks 5, 7 and 8 add commands. */
export interface Scheduler {
  attach(engine: TurnEngine): void;
  rules(): AdmissionRule[];
  /**
   * `changed` marks a change made outside the pass, so the pass emits `changed`: a model or setting change, and any
   * command of Tasks 5 to 8 that changes rows without applying an action (such as joinQueue while someone holds).
   */
  reconcile(opts?: { changed?: boolean }): void;
  view(): MachineView;
  phase(): Phase;
  deadlines(): Deadlines;
  subscribe(listener: (e: SchedulerEvent) => void): () => void;
  stop(): void;
  /** S-18: a free machine is offered at once. Throws invalid_state `holder` for the holder (PA-37). */
  joinQueue(userId: number): { position: number; offered: boolean };
  leaveQueue(userId: number): boolean;
  /** Queue contact by a status poll or a queue call (PA-39). */
  touch(userId: number): void;
  /** Whether the person has an event stream open; the hub tracks the streams themselves. Closing counts as contact. */
  setStreaming(userId: number, open: boolean): void;
  /** 1-based, or null when not queued. */
  queuePosition(userId: number): number | null;
  streamingUsers(): number[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

interface TurnColumns {
  last_request_at: number | null;
  last_reply_end_at: number | null;
  still_here_at: number | null;
}

/**
 * The runtime around the pure transition function: applies due actions one at a time, keeps one wake timer on the
 * injected clock, and runs before every admission (A-4).
 */
export function createScheduler(deps: { ctx: ServiceContext; ledger: PauseLedger }): Scheduler {
  const { ctx, ledger } = deps;
  const { db, clock, log } = ctx;
  let engine: TurnEngine | null = null;
  let unsubscribe = () => {};
  let handover: Omit<ViewHandover, "inflight"> | null = null;
  const listeners = new Set<(e: SchedulerEvent) => void>();
  let timer: TimerId | null = null;
  let stopped = false;
  let running = false;
  let again = false;
  // A change not yet announced with a `changed` event.
  let pending = false;
  // People with an event stream open: the S-18 "client is open" signal, lost on restart until clients reconnect.
  const streaming = new Set<number>();

  // A failing subscriber must not fail the caller (a release, an admission) or skip the reconcile that follows.
  const emit = (e: SchedulerEvent) => {
    for (const l of [...listeners]) {
      try {
        l(e);
      } catch (err) {
        log.error("scheduler.listener_failed", { error_name: err instanceof Error ? err.name : typeof err });
      }
    }
  };
  const notify = (userId: number, event: NotifyEvent) => emit({ type: "notify", userId, event });

  const attached = () => {
    if (!engine) throw new Error("scheduler has no turn engine");
    return engine;
  };

  /** A booked turn's booking is the holder's booking whose window holds the turn's start (plan, data model). */
  const bookingIdOf = (t: Turn): number | null =>
    t.kind !== "booked"
      ? null
      : // Only a live booking: an ended one (released, no-show, cancelled) can overlap a later booking of the same owner.
        (db.get<{ id: number }>(
          "SELECT id FROM bookings WHERE owner_user_id = ? AND start_at <= ? AND end_at > ? AND state IN ('scheduled', 'active')",
          t.holderUserId,
          t.startedAt,
          t.startedAt,
        )?.id ?? null);

  const view = (): MachineView => {
    const e = attached();
    const now = clock.now();
    const current = e.current();
    let turn: MachineView["turn"] = null;
    if (current) {
      const c = db.get<TurnColumns>("SELECT last_request_at, last_reply_end_at, still_here_at FROM turns WHERE id = ?", current.id)!;
      turn = {
        id: current.id,
        holderUserId: current.holderUserId,
        kind: current.kind,
        startedAt: current.startedAt,
        quietFrom: Math.max(c.last_request_at ?? current.startedAt, c.last_reply_end_at ?? current.startedAt),
        stillHereAt: c.still_here_at,
        inflight: e.inflight(current.id),
        bookingId: bookingIdOf(current),
      };
    }
    return {
      now,
      paused: ledger.isPaused(),
      elapsed: (from) => ledger.activeElapsed(from, now),
      dueAt: (anchor, duration) => ledger.dueAt(anchor, duration),
      d: readDurations(ctx.settings),
      maintenanceMode: db.get<{ m: number }>("SELECT maintenance_mode AS m FROM scheduler_state WHERE id = 1")?.m === 1,
      blocks: db.all<{ id: number; startAt: number; endAt: number }>(
        "SELECT id, start_at AS startAt, end_at AS endAt FROM maintenance_blocks WHERE end_at > ? AND removed_at IS NULL ORDER BY start_at, id",
        now,
      ),
      turn,
      handover: handover && { ...handover, inflight: e.inflight(handover.endedTurnId) },
      bookings: db.all<MachineView["bookings"][number]>(
        `SELECT id, owner_user_id AS ownerUserId, start_at AS startAt, end_at AS endAt, state, started_at AS startedAt
         FROM bookings WHERE state IN ('scheduled', 'active') AND (end_at > ? OR id = ?) ORDER BY start_at, id`,
        now - DAY_MS,
        // The open turn's own booking whatever its end, so a restart after a long outage still ends the turn (S-03).
        turn?.bookingId ?? null,
      ),
      queue: listQueue(db).map((q) => ({
        id: q.id,
        userId: q.user_id,
        joinedAt: q.joined_at,
        lastContactAt: q.last_contact_at,
        offeredAt: q.offered_at,
        streaming: streaming.has(q.user_id),
      })),
    };
  };

  const removeEntry = (entryId: number, reason: "contact_timeout" | "offer_lapsed") => {
    const userId = db.get<{ user_id: number }>("SELECT user_id FROM queue_entries WHERE id = ?", entryId)?.user_id;
    if (userId === undefined) return;
    deleteQueueEntry(db, userId);
    notify(userId, { type: "queue_removed", reason });
  };

  const apply = (action: MachineAction) => {
    const e = attached();
    switch (action.type) {
      case "remove_queue_entry":
        removeEntry(action.entryId, "contact_timeout");
        return;
      // S-18 and OQ-1: a lapsed offer removes the person; the next pass offers the new head or leaves the machine free.
      case "offer_lapsed":
        removeEntry(action.entryId, "offer_lapsed");
        return;
      // The `offer` notification follows from emitDueNotifications.
      case "make_offer":
        setOffer(db, action.entryId, clock.now());
        return;
      // PA-34: the person keeps their place and gets a fresh offer when the machine is next free.
      case "withdraw_offer":
        setOffer(db, action.entryId, null);
        return;
      case "end_turn":
        // The replies are not aborted here: the turn_ended listener starts the S-13 grace.
        e.endTurn(action.turnId, action.reason);
        return;
      case "finish_handover":
        e.abortInflight(action.turnId);
        handover = null;
        return;
      default:
        // Tasks 5, 7 and 8 apply the other actions.
        throw new Error(`scheduler action ${action.type} is not implemented`);
    }
  };

  // Each due notification is sent once: `warningsAt` keeps past times, so a later pass sees the same ones again.
  const sent = new Set<string>();
  const notifyOnce = (key: string, userId: number, event: NotifyEvent) => {
    if (sent.has(key)) return;
    sent.add(key);
    notify(userId, event);
  };
  // Task 7 adds booking_ready, the still-there card and the S-12 warnings, each through notifyOnce.
  const emitDueNotifications = (v: MachineView) => {
    const offer = v.queue.find((q) => q.offeredAt !== null);
    if (offer) {
      const expires = deadlines(v).offerExpiresAt;
      notifyOnce(`offer:${offer.id}:${offer.offeredAt}`, offer.userId, { type: "offer", expires_at: expires === null ? null : iso(expires) });
    }
  };

  const scheduleWake = (wake: number | null) => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    if (stopped || wake === null) return;
    // Clamped, and a timer that fires early only recomputes.
    timer = clock.setTimeout(safeReconcile, Math.min(Math.max(wake - clock.now(), 0), MAX_TIMER_MS));
  };

  const reconcile = (opts?: { changed?: boolean }) => {
    if (opts?.changed) pending = true;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      // Counted across the whole call: an action whose listener re-admits sets `again` on every step.
      let steps = 0;
      // A call during the pass runs the pass once more, and one `changed` covers both.
      do {
        again = false;
        for (;;) {
          const action = nextAction(view());
          if (!action) break;
          if (steps >= RECONCILE_STEP_LIMIT) {
            log.error("scheduler.step_limit");
            again = false;
            break;
          }
          steps++;
          apply(action);
          pending = true;
        }
        const v = view();
        emitDueNotifications(v);
        scheduleWake(nextWake(v));
      } while (again);
    } finally {
      running = false;
      again = false;
    }
    if (pending) {
      pending = false;
      emit({ type: "changed" });
    }
  };

  /** For timers and event listeners, where a throw would crash the process or break the caller. */
  function safeReconcile() {
    try {
      reconcile();
    } catch (e) {
      log.error("scheduler.reconcile_failed", { error_name: e instanceof Error ? e.name : typeof e });
    }
  }

  const scheduler: Scheduler = {
    attach(next) {
      unsubscribe();
      engine = next;
      unsubscribe = next.subscribe((e) => {
        if (e.type === "turn_started") {
          // PA-38: starting any turn leaves the queue, and the wait is kept on the turn.
          const entry = deleteQueueEntry(db, e.turn.holderUserId);
          if (entry) db.run("UPDATE turns SET queued_at = ? WHERE id = ?", entry.joined_at, e.turn.id);
          notify(e.turn.holderUserId, { type: "turn_started", turn_id: e.turn.id, kind: e.turn.kind, booking_id: bookingIdOf(e.turn) });
        } else if (e.type === "turn_ended") {
          const t = e.turn;
          const graceUntil = !NO_HANDOVER_REASONS.has(t.endReason!) && next.inflight(t.id) > 0 ? clock.now() + readDurations(ctx.settings).handoverGraceMs : null;
          if (graceUntil !== null) handover = { endedTurnId: t.id, holderUserId: t.holderUserId, endedAt: t.endedAt!, graceUntil };
          notify(t.holderUserId, { type: "turn_ended", turn_id: t.id, reason: t.endReason!, grace_until: graceUntil === null ? null : iso(graceUntil) });
        } else if (next.isCurrent(e.turnId)) {
          // PA-24: the quiet clock restarts when the last reply ends.
          db.run("UPDATE turns SET last_reply_end_at = ? WHERE id = ?", e.at, e.turnId);
        } else if (handover?.endedTurnId !== e.turnId) {
          return;
        }
        pending = true;
        // Synchronous, so the wake timer is set before the caller continues; a call during a pass only flags another.
        safeReconcile();
      });
    },
    rules: () => createSharingRules(scheduler),
    reconcile,
    view,
    phase: () => phaseOf(view()),
    deadlines: () => deadlines(view()),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    stop() {
      stopped = true;
      unsubscribe();
      scheduleWake(null);
    },
    joinQueue(userId) {
      // Transitions already due apply first, as before an admission (A-4): a lapsed offer or a lapsed holder.
      reconcile();
      if (attached().current()?.holderUserId === userId) {
        throw new ApiError("invalid_state", "You already hold the machine.", { reason: "holder" });
      }
      const existed = scheduler.queuePosition(userId) !== null;
      insertQueueEntry(db, userId, clock.now());
      // Joining is contact, so a stale place is not removed by the pass below.
      touchQueueEntry(db, userId, clock.now());
      reconcile({ changed: !existed });
      const queue = listQueue(db);
      const i = queue.findIndex((q) => q.user_id === userId);
      return { position: i + 1, offered: queue[i]!.offered_at !== null };
    },
    leaveQueue(userId) {
      if (!deleteQueueEntry(db, userId)) return false;
      reconcile({ changed: true });
      return true;
    },
    touch: (userId) => touchQueueEntry(db, userId, clock.now()),
    setStreaming(userId, open) {
      if (open) streaming.add(userId);
      else {
        streaming.delete(userId);
        touchQueueEntry(db, userId, clock.now());
      }
      // The contact timeout starts or stops, so the wake timer changes.
      reconcile();
    },
    queuePosition(userId) {
      const i = listQueue(db).findIndex((q) => q.user_id === userId);
      return i === -1 ? null : i + 1;
    },
    streamingUsers: () => [...streaming],
  };
  return scheduler;
}
