import type { NotifyEvent } from "@irl/shared";
import type { TimerId } from "../clock";
import type { ServiceContext } from "../context";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor } from "../records/audit";
import { finishBooking, getBooking, markBookingStarted, type BookingCanceller, type BookingRow } from "./bookings";
import { getMaintenanceMode, insertBlock, listBlocks, removeBlock as removeBlockRow, setMaintenanceModeRow, type BlockRow } from "./maintenance";
import { deadlines, nextAction, nextWake, phaseOf, reservedBooking, stillHere as isStillHere, type Deadlines, type MachineAction, type MachineView, type Phase, type ViewHandover } from "./machine";
import type { PauseLedger } from "./pause";
import { deleteQueueEntry, insertQueueEntry, listQueue, setOffer, touchQueueEntry } from "./queue";
import { createSharingRules } from "./rules";
import { readDurations } from "./setting-constraints";
import { NO_HANDOVER_REASONS, type AdmissionRule, type Turn, type TurnEndReason } from "./types";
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
  /** S-10: whether the current booked turn's still-there card shows, which an outage does not hide (S-22). */
  cardShowing(): boolean;
  /** S-14, PA-35: starts the caller's reserved booking or claims their offer. Throws invalid_state `not_reserved` or `handover`. */
  imHere(userId: number): Turn;
  /** S-09: holds the booked turn to the longer quiet release while the card shows; idempotent once set. Throws `no_card`. */
  stillHere(userId: number): { quietReleaseAt: number | null };
  /**
   * Scheduled, reserved or active; an owner's cancel of a running booking is an early release (S-05, PA-55). With an
   * actor (S-20), `booking.cancelled` is appended in the cancellation's transaction.
   */
  cancelBooking(bookingId: number, by: BookingCanceller, actor?: AuditActor): BookingRow;
  /** Section 4.3, OQ-2: on ends the current turn with the grace; off restores nothing. Audited only when it changes. */
  setMaintenanceMode(on: boolean, actor: AuditActor): void;
  /** PA-41: cancels every scheduled or active booking that overlaps the block, whole. Throws invalid_request for bad times. */
  addBlock(input: { startAt: number; endAt: number }, actor: AuditActor): { block: BlockRow; cancelledBookingIds: number[] };
  /** Restores no cancelled booking. Throws not_found for a missing or removed block. */
  removeBlock(id: number, actor: AuditActor): BlockRow;
  /** S-20, PA-42: ends the current turn with the grace. Throws invalid_state `turn_not_current`. */
  adminEndTurn(turnId: number, actor: AuditActor): Turn;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_MS = 60_000;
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
  // The deadline the wake timer is armed for. Any pass at or after it crosses a deadline, and so changes the status (a
  // phase, a card, a warning) even when no action applies; the timer itself may fire late, after another pass.
  let armedAt: number | null = null;
  let stopped = false;
  let running = false;
  let again = false;
  // A change not yet announced with a `changed` event.
  let pending = false;
  // Ended turns whose replies still run, by holder: S-16 continuation and PA-32 conversion and chaining end a turn with
  // no handover, and the holder's next turn counts those replies and their drain as its own.
  const carried = new Map<number, number>();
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

  /** The turn's replies, plus those its holder's earlier turns carried over. */
  const repliesOf = (e: TurnEngine, turnId: number, holderUserId: number) => {
    let n = e.inflight(turnId);
    for (const [id, holder] of carried) if (holder === holderUserId && id !== turnId) n += e.inflight(id);
    return n;
  };

  /** S-05, S-09, S-16, PA-32, PA-42: what the end of a booked turn makes of its booking. */
  const finishBookedTurn = (t: Turn) => {
    const id = bookingIdOf(t);
    if (id === null) return;
    const reason = t.endReason!;
    if (reason === "booking_ended" || reason === "booking_ended_continued" || reason === "booking_chained") {
      finishBooking(db, id, "completed", getBooking(db, id)!.end_at, reason);
    } else if (reason === "released") {
      finishBooking(db, id, "released", t.endedAt!, "early_end");
    } else if (reason === "booked_quiet" || reason === "booked_quiet_final" || reason === "admin_ended") {
      finishBooking(db, id, "released", t.endedAt!, reason);
    } else if (reason === "maintenance") {
      // OQ-2: the switch cancels the interrupted booking; the time held stays charged (PA-25) and it is no no-show.
      finishBooking(db, id, "cancelled", t.endedAt!, "maintenance");
      notify(t.holderUserId, { type: "booking_cancelled", booking_id: id, by: "maintenance" });
    }
    // booking_cancelled and account_disabled: the canceller already set the state.
  };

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
        inflight: repliesOf(e, current.id, current.holderUserId),
        bookingId: bookingIdOf(current),
      };
    }
    return {
      now,
      paused: ledger.isPaused(),
      elapsed: (from) => ledger.activeElapsed(from, now),
      dueAt: (anchor, duration) => ledger.dueAt(anchor, duration),
      d: readDurations(ctx.settings),
      maintenanceMode: getMaintenanceMode(db),
      blocks: listBlocks(db, { from: now }).map((b) => ({ id: b.id, startAt: b.start_at, endAt: b.end_at })),
      turn,
      handover: handover && { ...handover, inflight: repliesOf(e, handover.endedTurnId, handover.holderUserId) },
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
      case "finish_handover": {
        const holder = handover?.holderUserId;
        const ids = [action.turnId, ...[...carried].filter(([, h]) => h === holder).map(([id]) => id)];
        handover = null;
        for (const id of ids) e.abortInflight(id);
        return;
      }
      // S-16, PA-33: the holder keeps the machine as a new walk-up turn.
      case "continue_as_walk_up": {
        const ended = e.endTurn(action.turnId, "booking_ended_continued");
        if (ended) e.admit(ended.holderUserId);
        return;
      }
      // PA-32: reservedRule turns the holder's next admission into the booked turn.
      case "start_own_booking": {
        const reason: TurnEndReason = e.current()?.kind === "walk_up" ? "booking_started_own" : "booking_chained";
        const ended = e.endTurn(action.turnId, reason);
        if (ended) e.admit(ended.holderUserId);
        return;
      }
      // S-04, PA-47.
      case "close_unstarted_booking": {
        const b = getBooking(db, action.bookingId)!;
        finishBooking(db, b.id, "no_show", Math.min(clock.now(), b.end_at), "no_show");
        return;
      }
      // OQ-2: cancelled at its start, or when the switch went on during its reserved window (PA-25).
      case "cancel_for_maintenance": {
        const b = getBooking(db, action.bookingId)!;
        const switchedAt = db.get<{ at: number | null }>("SELECT maintenance_changed_at AS at FROM scheduler_state WHERE id = 1")?.at ?? clock.now();
        finishBooking(db, b.id, "cancelled", Math.min(clock.now(), Math.max(b.start_at, switchedAt)), "maintenance");
        notify(b.owner_user_id, { type: "booking_cancelled", booking_id: b.id, by: "maintenance" });
        return;
      }
    }
  };

  // Each due notification is sent once: `warningsAt` keeps past times, so a later pass sees the same ones again. Each key
  // maps to the offer, booking or turn it belongs to, and is dropped once that leaves the view.
  const sent = new Map<string, string>();
  const notifyOnce = (scope: string, key: string, userId: number, event: NotifyEvent) => {
    const k = `${scope}/${key}`;
    if (sent.has(k)) return;
    sent.set(k, scope);
    notify(userId, event);
  };
  const emitDueNotifications = (v: MachineView) => {
    const dl = deadlines(v);
    const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));
    const offer = v.queue.find((q) => q.offeredAt !== null);
    const offerScope = offer && `offer:${offer.id}:${offer.offeredAt}`;
    if (offer) notifyOnce(offerScope!, "offer", offer.userId, { type: "offer", expires_at: isoOrNull(dl.offerExpiresAt) });
    // S-14: only once any handover is over, when the machine waits for the owner.
    const r = dl.phase === "reserved" ? reservedBooking(v) : null;
    if (r) notifyOnce(`booking:${r.id}`, "ready", r.ownerUserId, { type: "booking_ready", booking_id: r.id, no_show_at: isoOrNull(dl.noShowAt) });
    const turn = v.turn;
    const turnScope = turn && `turn:${turn.id}`;
    if (turn && dl.cardAt !== null && dl.cardAt <= v.now) {
      notifyOnce(turnScope!, `card:${turn.quietFrom}`, turn.holderUserId, { type: "card", card: { type: "still_there", release_at: isoOrNull(dl.quietReleaseAt) } });
    }
    // S-12: each warning at or after its time, including one already due when the turn starts (owner decision).
    if (turn && dl.nextStartAt !== null) {
      dl.warningsAt.forEach((at, i) => {
        if (at > v.now) return;
        const minutes = v.d.bookingWarningsMs[i]! / MIN_MS;
        notifyOnce(turnScope!, `warn:${dl.nextStartAt}:${minutes}`, turn.holderUserId, {
          type: "card",
          card: { type: "booking_warning", starts_at: iso(dl.nextStartAt!), minutes_before: minutes },
        });
      });
    }
    const live = new Set([offerScope, turnScope, ...v.bookings.map((b) => `booking:${b.id}`)]);
    for (const [k, scope] of sent) if (!live.has(scope)) sent.delete(k);
  };

  // From active time rather than cardAt, which is null while the timers pause although the card still shows (S-22), or
  // from the card already sent: an outage backdated to the first failed probe (PA-23) can lower the active time.
  const cardShowing = (v: MachineView) => {
    const t = v.turn;
    if (t?.kind !== "booked" || isStillHere(t)) return false;
    return sent.has(`turn:${t.id}/card:${t.quietFrom}`) || (t.inflight === 0 && v.elapsed(t.quietFrom) >= v.d.quietReleaseMs - v.d.stillThereLeadMs);
  };

  const scheduleWake = (wake: number | null) => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    armedAt = stopped ? null : wake;
    if (armedAt === null) return;
    // Clamped, and a timer that fires early only recomputes.
    timer = clock.setTimeout(safeReconcile, Math.min(Math.max(armedAt - clock.now(), 0), MAX_TIMER_MS));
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
        // Against the view the pass acts on: the clock can reach the armed deadline during the pass.
        if (armedAt !== null && v.now >= armedAt) pending = true;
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

  // Owner decision: refused for maintenance before any other reason.
  const throwIfMaintenance = (phase: Phase) => {
    if (phase === "maintenance") throw new ApiError("invalid_state", "The machine is in maintenance.", { reason: "maintenance" });
  };

  const scheduler: Scheduler = {
    attach(next) {
      unsubscribe();
      engine = next;
      unsubscribe = next.subscribe((e) => {
        if (e.type === "turn_started") {
          // PA-38: starting any turn leaves the queue, and the wait is kept on the turn.
          const entry = deleteQueueEntry(db, e.turn.holderUserId);
          if (entry) db.run("UPDATE turns SET queued_at = ? WHERE id = ?", entry.joined_at, e.turn.id);
          const bookingId = bookingIdOf(e.turn);
          // S-14: the booked turn starts its booking.
          if (bookingId !== null) markBookingStarted(db, bookingId, e.turn.startedAt);
          notify(e.turn.holderUserId, { type: "turn_started", turn_id: e.turn.id, kind: e.turn.kind, booking_id: bookingId });
        } else if (e.type === "turn_ended") {
          const t = e.turn;
          const noHandover = NO_HANDOVER_REASONS.has(t.endReason!);
          if (noHandover && next.inflight(t.id) > 0) carried.set(t.id, t.holderUserId);
          const graceUntil = !noHandover && repliesOf(next, t.id, t.holderUserId) > 0 ? clock.now() + readDurations(ctx.settings).handoverGraceMs : null;
          if (graceUntil !== null) handover = { endedTurnId: t.id, holderUserId: t.holderUserId, endedAt: t.endedAt!, graceUntil };
          if (t.kind === "booked") finishBookedTurn(t);
          notify(t.holderUserId, { type: "turn_ended", turn_id: t.id, reason: t.endReason!, grace_until: graceUntil === null ? null : iso(graceUntil) });
        } else {
          const holder = carried.get(e.turnId);
          carried.delete(e.turnId);
          const current = next.current();
          if (next.isCurrent(e.turnId) || (holder !== undefined && current?.holderUserId === holder)) {
            // PA-24: the quiet clock restarts when the last reply ends, a carried one included.
            db.run("UPDATE turns SET last_reply_end_at = ? WHERE id = ?", e.at, current!.id);
          } else if (handover === null || (handover.endedTurnId !== e.turnId && handover.holderUserId !== holder)) {
            return;
          }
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
      if (open) {
        // A contact timeout already due applies first: opening a stream does not renew it (S-18, A-4).
        reconcile();
        streaming.add(userId);
      } else {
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
    cardShowing: () => cardShowing(view()),
    imHere(userId) {
      reconcile();
      const v = view();
      const phase = phaseOf(v);
      throwIfMaintenance(phase);
      const mine =
        (phase === "reserved" && reservedBooking(v)!.ownerUserId === userId) ||
        (phase === "offered" && v.queue.find((q) => q.offeredAt !== null)!.userId === userId);
      const r = mine ? attached().admit(userId) : null;
      if (r?.ok) return r.turn;
      if (phase === "handover") throw new ApiError("invalid_state", "The machine is passing between turns.", { reason: "handover" });
      throw new ApiError("invalid_state", "Nothing is waiting for you to start.", { reason: "not_reserved" });
    },
    stillHere(userId) {
      reconcile();
      const v = view();
      throwIfMaintenance(phaseOf(v));
      const t = v.turn;
      const noCard = () => new ApiError("invalid_state", "There is no card to answer.", { reason: "no_card" });
      if (t?.kind !== "booked" || t.holderUserId !== userId) throw noCard();
      if (!isStillHere(t)) {
        if (!cardShowing(v)) throw noCard();
        db.run("UPDATE turns SET still_here_at = ? WHERE id = ?", clock.now(), t.id);
        reconcile({ changed: true });
      }
      return { quietReleaseAt: scheduler.deadlines().quietReleaseAt };
    },
    cancelBooking(bookingId, by, actor) {
      reconcile();
      // Read after the reconcile, so the audited state includes transitions already due.
      const b = getBooking(db, bookingId);
      if (!b || (by.kind === "owner" && b.owner_user_id !== by.userId)) throw new ApiError("not_found", "Booking not found.");
      if (b.state !== "scheduled" && b.state !== "active") {
        throw new ApiError("invalid_state", "This booking can no longer be cancelled.", { reason: "not_cancellable" });
      }
      const e = attached();
      // Every cancellation of a running booking ends its turn: a booked turn whose booking is gone has no end.
      const running = view().turn?.bookingId === b.id ? e.current() : null;
      if (running && by.kind === "owner") {
        e.release(by.userId);
      } else {
        db.transaction(() => {
          // Before its start nothing is charged (PA-25): ended_at precedes start_at.
          finishBooking(db, b.id, "cancelled", clock.now(), by.kind, by.kind === "owner" || by.kind === "admin" ? by.userId : null);
          // PA-42: with the S-13 grace, from the turn_ended listener.
          if (running) e.endTurn(running.id, "booking_cancelled");
          if (actor) {
            appendAudit(db, clock, {
              actor,
              action: "booking.cancelled",
              targetKind: "booking",
              targetId: String(b.id),
              details: { owner_user_id: b.owner_user_id, state_before: b.state },
            });
          }
        });
        if (by.kind === "admin" || by.kind === "maintenance") notify(b.owner_user_id, { type: "booking_cancelled", booking_id: b.id, by: by.kind });
      }
      reconcile({ changed: true });
      return getBooking(db, bookingId)!;
    },
    setMaintenanceMode(on, actor) {
      reconcile();
      if (getMaintenanceMode(db) === on) return;
      db.transaction(() => {
        setMaintenanceModeRow(db, on, clock.now());
        appendAudit(db, clock, { actor, action: "maintenance.mode_changed", details: { on } });
      });
      reconcile({ changed: true });
    },
    addBlock(input, actor) {
      if (actor.kind !== "user") throw new Error("a maintenance block is created by an admin");
      reconcile();
      const { startAt, endAt } = input;
      const now = clock.now();
      if (startAt % MIN_MS !== 0 || endAt % MIN_MS !== 0 || endAt <= startAt || startAt < now - (now % MIN_MS)) {
        throw new ApiError("invalid_request", "A block uses whole minutes, ends after it starts and starts no earlier than the current minute.");
      }
      const e = attached();
      const runningBookingId = view().turn?.bookingId ?? null;
      // One transaction: the block, every cancellation and the audit, or nothing. Turn events wait for the commit.
      const { block, cancelled } = db.transaction(() => {
        const block = insertBlock(db, clock, input, actor.userId);
        const cancelled = db.all<{ id: number; owner_user_id: number }>(
          "SELECT id, owner_user_id FROM bookings WHERE state IN ('scheduled', 'active') AND start_at < ? AND end_at > ? ORDER BY start_at, id",
          endAt,
          startAt,
        );
        for (const c of cancelled) {
          // PA-25: the time held so far stays charged, the rest is credited.
          finishBooking(db, c.id, "cancelled", now, "maintenance");
          // A booked turn whose booking is gone has no end: it ends with the S-13 grace.
          if (c.id === runningBookingId) e.endTurn(e.current()!.id, "booking_cancelled");
        }
        appendAudit(db, clock, {
          actor,
          action: "maintenance.block_created",
          targetKind: "maintenance_block",
          targetId: String(block.id),
          details: { start_at: iso(startAt), end_at: iso(endAt), cancelled_count: cancelled.length },
        });
        return { block, cancelled };
      });
      for (const c of cancelled) notify(c.owner_user_id, { type: "booking_cancelled", booking_id: c.id, by: "maintenance" });
      reconcile({ changed: true });
      return { block, cancelledBookingIds: cancelled.map((c) => c.id) };
    },
    removeBlock(id, actor) {
      reconcile();
      const row = db.transaction(() => {
        const removed = removeBlockRow(db, clock, id);
        if (removed) appendAudit(db, clock, { actor, action: "maintenance.block_removed", targetKind: "maintenance_block", targetId: String(id) });
        return removed;
      });
      if (!row) throw new ApiError("not_found", "Maintenance block not found.");
      reconcile({ changed: true });
      return row;
    },
    adminEndTurn(turnId, actor) {
      reconcile();
      const e = attached();
      if (!e.isCurrent(turnId)) throw new ApiError("invalid_state", "That turn is no longer current.", { reason: "turn_not_current" });
      const ended = db.transaction(() => {
        // The turn_ended listener starts the S-13 grace and releases a booked turn's booking (PA-42).
        const turn = e.endTurn(turnId, "admin_ended")!;
        appendAudit(db, clock, {
          actor,
          action: "turn.ended",
          targetKind: "turn",
          targetId: String(turnId),
          details: { holder_user_id: turn.holderUserId, kind: turn.kind },
        });
        return turn;
      });
      reconcile({ changed: true });
      return ended;
    },
  };
  return scheduler;
}
