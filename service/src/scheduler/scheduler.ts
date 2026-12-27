import type { NotifyEvent } from "@irl/shared";
import type { TimerId } from "../clock";
import type { ServiceContext } from "../context";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor } from "../records/audit";
import { BOOKING_LOOKBACK_MS, bookedTurnBookingId, cancelUnstartedForMaintenance, closeUnstarted, finishBooking, finishBookingForTurnEnd, getBooking, markBookingStarted, type BookingCanceller, type BookingRow } from "./bookings";
import { getMaintenanceMode, insertBlock, listBlocks, removeBlock as removeBlockRow, setMaintenanceModeRow, type BlockRow } from "./maintenance";
import { deadlines, idle, nextWake, phaseOf, reservedBooking, rowsDisagree, stillHere as isStillHere, type Deadlines, type MachineAction, type MachineView, type Phase, type ViewHandover, type ViewTurn } from "./machine";
import type { PauseLedger } from "./pause";
import { deleteQueueEntry, insertQueueEntry, listQueue, setOffer, touchQueueEntry } from "./queue";
import { repairTurnRows } from "./recovery";
import { createSharingRules } from "./rules";
import { layOut, lostOffer, nextSeatAction, seatFor, type LabView } from "./seats";
import { readDurations } from "./setting-constraints";
import { NO_HANDOVER_REASONS, type AdmissionRule, type Turn, type TurnEndReason } from "./types";
import type { TurnEngine } from "./turns";

/** Bun and Node.js fire a longer setTimeout almost at once (Review Focus 1). */
export const MAX_TIMER_MS = 2_147_483_647;
export const RECONCILE_STEP_LIMIT = 50;
/** PA-431: how long a seat is idle before paused agents may take it. */
export const RESUME_AFTER_MS = 5 * 60_000;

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
  /** The whole machine as of `now`, or of a new reading of the clock. */
  lab(now?: number): LabView;
  /** One view for each seat, the longest turn's first (S-21). */
  seats(now?: number): MachineView[];
  /** The first seat, which is the whole machine while there is one. What all seats share, such as maintenance, is the same on each. */
  view(now?: number): MachineView;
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
  /** S-10: whether the still-there card of the seat's booked turn shows, which an outage does not hide (S-22). */
  cardShowing(seat?: MachineView): boolean;
  /** S-27, PA-431: whether some seat has been idle for RESUME_AFTER_MS without a break, so that paused agents may take it. */
  agentsMayResume(): boolean;
  /** S-14, PA-35: starts the caller's reserved booking or claims their offer. Throws invalid_state `not_reserved` or `handover`. */
  imHere(userId: number): Turn;
  /** S-09: holds the booked turn to the longer quiet release while the card shows; idempotent once set. Throws `no_card`. */
  stillHere(userId: number): { quietReleaseAt: number | null };
  /**
   * Scheduled, reserved or active; an owner's cancel of a running booking is an early release (S-05, PA-55). With an
   * actor (S-20), `booking.cancelled` is appended in the cancellation's transaction.
   */
  cancelBooking(bookingId: number, by: BookingCanceller, actor?: AuditActor): BookingRow;
  /** Section 4.3, OQ-2: on ends every current turn with the grace; off restores nothing. Audited only when it changes. */
  setMaintenanceMode(on: boolean, actor: AuditActor): void;
  /** PA-41: cancels every scheduled or active booking that overlaps the block, whole. Throws invalid_request for bad times. */
  addBlock(input: { startAt: number; endAt: number }, actor: AuditActor): { block: BlockRow; cancelledBookingIds: number[] };
  /** Restores no cancelled booking. Throws not_found for a missing or removed block. */
  removeBlock(id: number, actor: AuditActor): BlockRow;
  /** S-20, PA-42: ends a current turn with the grace. Throws invalid_state `turn_not_current`. */
  adminEndTurn(turnId: number, actor: AuditActor): Turn;
}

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
export function createScheduler(deps: { ctx: ServiceContext; ledger: PauseLedger; checkGap?: () => void }): Scheduler {
  const { ctx, ledger } = deps;
  const { db, clock, log } = ctx;
  let engine: TurnEngine | null = null;
  let unsubscribe = () => {};
  /** The graces that run, by ended turn. */
  const handovers = new Map<number, Omit<ViewHandover, "inflight">>();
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
  // The turns whose still-there card showed at the last pass, so that an admitted request knows if it clears one (PA-401).
  let cardsUp = new Set<number>();
  // PA-431: since when some seat has been idle, or null. In memory, so a restart, which is an outage, starts it again.
  let idleSince: number | null = null;
  // Ended turns whose replies still run, by holder: S-16 continuation and PA-32 conversion and chaining end a turn with
  // no handover, and the holder's next turn counts those replies and their drain as its own.
  const carried = new Map<number, number>();
  // PA-24: the end of an open turn's last reply when its write failed, so that the quiet clock still starts there.
  const unsavedReplyEnds = new Map<number, number>();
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

  /**
   * For work that must not keep the rest from happening, such as the write that follows a turn's commit: a failure is
   * logged, and the next pass repairs the rows (PA-435). Returns whether it worked.
   */
  const attempt = (event: string, fn: () => void): boolean => {
    try {
      fn();
      return true;
    } catch (err) {
      log.error(event, { error_name: err instanceof Error ? err.name : typeof err });
      return false;
    }
  };

  const attached = () => {
    if (!engine) throw new Error("scheduler has no turn engine");
    return engine;
  };

  const bookingIdOf = (t: Turn) => bookedTurnBookingId(db, t);

  /** The turn's replies, plus those its holder's earlier turns carried over. */
  const repliesOf = (e: TurnEngine, turnId: number, holderUserId: number) => {
    let n = e.inflight(turnId);
    for (const [id, holder] of carried) if (holder === holderUserId && id !== turnId) n += e.inflight(id);
    return n;
  };

  const finishBookedTurn = (t: Turn) => {
    const id = bookingIdOf(t);
    if (id === null || !finishBookingForTurnEnd(db, getBooking(db, id)!, t.endReason!, t.endedAt!)) return;
    if (t.endReason === "maintenance") notify(t.holderUserId, { type: "booking_cancelled", booking_id: id, by: "maintenance" });
  };

  const viewTurn = (e: TurnEngine, t: Turn): ViewTurn => {
    const c = db.get<TurnColumns>("SELECT last_request_at, last_reply_end_at, still_here_at FROM turns WHERE id = ?", t.id)!;
    return {
      id: t.id,
      holderUserId: t.holderUserId,
      kind: t.kind,
      startedAt: t.startedAt,
      quietFrom: Math.max(c.last_request_at ?? t.startedAt, c.last_reply_end_at ?? t.startedAt, unsavedReplyEnds.get(t.id) ?? 0),
      stillHereAt: c.still_here_at,
      inflight: repliesOf(e, t.id, t.holderUserId),
      bookingId: bookingIdOf(t),
    };
  };

  const lab = (now = clock.now()): LabView => {
    const e = attached();
    const turns = e.open().map((t) => viewTurn(e, t));
    return {
      now,
      paused: ledger.isPaused(),
      elapsed: (from) => ledger.activeElapsed(from, now),
      dueAt: (anchor, duration) => ledger.dueAt(anchor, duration),
      d: readDurations(ctx.settings),
      maintenanceMode: getMaintenanceMode(db),
      // A block may start earlier in its creation minute (PA-41): it acts, and dates a turn's end, from its creation.
      blocks: listBlocks(db, { from: now }).map((b) => ({ id: b.id, startAt: Math.max(b.start_at, b.created_at), endAt: b.end_at })),
      capacity: ctx.settings.get("machine.capacity"),
      turns,
      handovers: [...handovers.values()].map((h) => ({ ...h, inflight: repliesOf(e, h.endedTurnId, h.holderUserId) })),
      bookings: db.all<LabView["bookings"][number]>(
        `SELECT id, owner_user_id AS ownerUserId, start_at AS startAt, end_at AS endAt, state, started_at AS startedAt, created_at AS createdAt
         FROM bookings WHERE state IN ('scheduled', 'active') AND (end_at > ? OR id IN (SELECT value FROM json_each(?))) ORDER BY start_at, id`,
        now - BOOKING_LOOKBACK_MS,
        // The open turns' own bookings whatever their end, so a restart after a long outage still ends the turns (S-03).
        JSON.stringify(turns.map((t) => t.bookingId)),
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
  const seats = (now?: number) => layOut(lab(now));
  const view = (now?: number) => seats(now)[0]!;

  const removeEntry = (entryId: number, reason: "contact_timeout" | "offer_lapsed") => {
    const userId = db.get<{ user_id: number }>("SELECT user_id FROM queue_entries WHERE id = ?", entryId)?.user_id;
    if (userId === undefined) return;
    deleteQueueEntry(db, userId);
    notify(userId, { type: "queue_removed", reason });
  };

  /** `now` is that of the view the action was decided on. */
  const apply = (action: MachineAction, now: number) => {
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
        e.endTurn(action.turnId, action.reason, { at: action.at });
        return;
      case "finish_handover": {
        const holder = handovers.get(action.turnId)?.holderUserId;
        const ids = [action.turnId, ...[...carried].filter(([, h]) => h === holder).map(([id]) => id)];
        handovers.delete(action.turnId);
        // Each turn's replies are cut, whatever another's abort does.
        for (const id of ids) attempt("scheduler.abort_failed", () => void e.abortInflight(id));
        return;
      }
      // S-16, PA-33: the holder keeps the machine as a new walk-up turn.
      case "continue_as_walk_up":
        e.replaceTurn(action.turnId, "booking_ended_continued", { kind: "walk_up", endedAt: action.at, now });
        return;
      // PA-32: at the view's time, which the booking covers, so the booked turn finds it.
      case "start_own_booking": {
        const reason: TurnEndReason = e.open().find((t) => t.id === action.turnId)?.kind === "walk_up" ? "booking_started_own" : "booking_chained";
        e.replaceTurn(action.turnId, reason, { kind: "booked", endedAt: action.at, now });
        return;
      }
      // S-04, PA-47, PA-433.
      case "close_unstarted_booking": {
        closeUnstarted(db, ledger, readDurations(ctx.settings).noShowMs, getBooking(db, action.bookingId)!, clock.now());
        return;
      }
      // OQ-2: cancelled at its start, or when the switch went on during its reserved window (PA-25).
      case "cancel_for_maintenance": {
        const b = getBooking(db, action.bookingId)!;
        cancelUnstartedForMaintenance(db, b, clock.now());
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
  /** With the quiet time in force, so that a changed setting gives a card of its own (PA-43). */
  const cardKey = (v: MachineView) => `card:${v.turn!.quietFrom}:${v.d.quietReleaseMs}:${v.d.stillThereLeadMs}`;
  /** Returns the scopes that are in the view. */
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
      notifyOnce(turnScope!, cardKey(v), turn.holderUserId, { type: "card", card: { type: "still_there", release_at: isoOrNull(dl.quietReleaseAt) } });
    }
    // S-12, PA-432: each warning at or after its time, including one already due when the turn starts (owner decision). Of
    // several due at once only the shortest lead, the last of the list, is sent, and the others count as sent.
    const leads = v.d.bookingWarningsMs.filter((_, i) => dl.warningsAt[i]! <= v.now).map((ms) => ms / MIN_MS);
    if (turn && leads.length > 0) {
      const key = (minutes: number) => `warn:${dl.turnHardEnd}:${minutes}`;
      const minutes = leads.at(-1)!;
      notifyOnce(turnScope!, key(minutes), turn.holderUserId, {
        type: "card",
        card: { type: "booking_warning", starts_at: iso(dl.turnHardEnd!), minutes_before: minutes, kind: dl.endKind! },
      });
      for (const m of leads) sent.set(`${turnScope}/${key(m)}`, turnScope!);
    }
    return [offerScope, turnScope, ...v.bookings.map((b) => `booking:${b.id}`)];
  };

  // From active time rather than cardAt, which is null while the timers pause although the card still shows (S-22), or
  // from the card already sent: an outage backdated to the first failed probe (PA-23) can lower the active time.
  const cardShowing = (v: MachineView) => {
    const t = v.turn;
    if (t?.kind !== "booked" || isStillHere(t)) return false;
    return sent.has(`turn:${t.id}/${cardKey(v)}`) || (t.inflight === 0 && v.elapsed(t.quietFrom) >= v.d.quietReleaseMs - v.d.stillThereLeadMs);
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
    // S-22: before the view, so that a time in which nothing ran ends no turn, place or offer.
    deps.checkGap?.();
    running = true;
    try {
      // PA-435: a repair that failed waits for the next pass.
      let repairFailed = false;
      // Counted across the whole call: an action whose listener re-admits sets `again` on every step.
      let steps = 0;
      // A call during the pass runs the pass once more, and one `changed` covers both.
      do {
        again = false;
        let all: MachineView[];
        for (;;) {
          all = seats();
          const lost = lostOffer(all);
          const torn = !lost && all.some(rowsDisagree);
          const repair = torn && !repairFailed;
          // The grace of a handover does not wait for the rows, and nothing else is decided on wrong ones.
          const action = lost ?? (repair ? null : nextSeatAction(torn ? all.filter((v) => v.handover) : all));
          if (!repair && !action) break;
          if (steps >= RECONCILE_STEP_LIMIT) {
            log.error("scheduler.step_limit");
            again = false;
            break;
          }
          steps++;
          if (action) apply(action, all[0]!.now);
          else if (!attempt("scheduler.repair_failed", () => void repairTurnRows(db, attached().open(), ctx.settings.get("machine.capacity")))) {
            repairFailed = true;
            continue;
          }
          pending = true;
        }
        // The rest reads the views that found nothing due: a deadline that the clock has reached since is still ahead of them,
        // so the wake is set for it.
        const now = all[0]!.now;
        if (armedAt !== null && now >= armedAt) pending = true;
        const live = new Set(all.flatMap(emitDueNotifications));
        for (const [k, scope] of sent) if (!live.has(scope)) sent.delete(k);
        cardsUp = new Set(all.filter(cardShowing).map((v) => v.turn!.id));
        // An outage since then, such as a gap of the heartbeat, starts it again, and so does a clock set back.
        const unbroken = idleSince !== null && all[0]!.elapsed(idleSince) === now - idleSince;
        if (!all.some(idle)) idleSince = null;
        else if (!unbroken) idleSince = now;
        const wakes = all.map(nextWake).filter((at) => at !== null);
        // The pass at that time tells the open clients.
        if (idleSince !== null && idleSince + RESUME_AFTER_MS > now) wakes.push(idleSince + RESUME_AFTER_MS);
        scheduleWake(wakes.length > 0 ? Math.min(...wakes) : null);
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
        // The pass before the admission (A-4) set `cardsUp`. Without a card nothing visible changes, so nothing is sent.
        if (e.type === "request_admitted" && !cardsUp.has(e.turn.id)) return;
        if (e.type === "turn_started") {
          // PA-38: starting any turn leaves the queue, and the wait is kept on the turn.
          attempt("scheduler.turn_write_failed", () => {
            const entry = deleteQueueEntry(db, e.turn.holderUserId);
            if (entry) db.run("UPDATE turns SET queued_at = ? WHERE id = ?", entry.joined_at, e.turn.id);
          });
          const bookingId = bookingIdOf(e.turn);
          // S-14: the booked turn starts its booking.
          if (bookingId !== null) attempt("scheduler.turn_write_failed", () => markBookingStarted(db, bookingId, e.turn.startedAt));
          notify(e.turn.holderUserId, { type: "turn_started", turn_id: e.turn.id, kind: e.turn.kind, booking_id: bookingId });
        } else if (e.type === "turn_ended") {
          const t = e.turn;
          const noHandover = NO_HANDOVER_REASONS.has(t.endReason!);
          if (noHandover && next.inflight(t.id) > 0) carried.set(t.id, t.holderUserId);
          const graceUntil = !noHandover && repliesOf(next, t.id, t.holderUserId) > 0 ? clock.now() + readDurations(ctx.settings).handoverGraceMs : null;
          if (graceUntil !== null) handovers.set(t.id, { endedTurnId: t.id, holderUserId: t.holderUserId, endedAt: t.endedAt!, graceUntil });
          unsavedReplyEnds.delete(t.id);
          if (t.kind === "booked") attempt("scheduler.turn_write_failed", () => finishBookedTurn(t));
          notify(t.holderUserId, { type: "turn_ended", turn_id: t.id, reason: t.endReason!, grace_until: graceUntil === null ? null : iso(graceUntil) });
        } else if (e.type === "inflight_drained") {
          const holder = carried.get(e.turnId);
          carried.delete(e.turnId);
          const turn = next.open().find((t) => t.id === e.turnId || t.holderUserId === holder);
          if (turn) {
            // PA-24: the quiet clock restarts when the last reply ends, a carried one included.
            const saved = attempt("scheduler.turn_write_failed", () => void db.run("UPDATE turns SET last_reply_end_at = ? WHERE id = ?", e.at, turn.id));
            if (saved) unsavedReplyEnds.delete(turn.id);
            else unsavedReplyEnds.set(turn.id, e.at);
          } else if (![...handovers.values()].some((h) => h.endedTurnId === e.turnId || h.holderUserId === holder)) {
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
    lab,
    seats,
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
      if (attached().current(userId)) {
        throw new ApiError("invalid_state", "You already hold the machine.", { reason: "holder" });
      }
      const existed = scheduler.queuePosition(userId) !== null;
      insertQueueEntry(db, userId, clock.now());
      // Joining is contact, so a stale place is not removed by the pass below.
      touchQueueEntry(db, userId, clock.now());
      reconcile({ changed: !existed });
      const queue = listQueue(db);
      const i = queue.findIndex((q) => q.user_id === userId);
      // An offer of theirs ran out between the two passes and took the place with it: this call joins again, at the end.
      if (i === -1) return scheduler.joinQueue(userId);
      return { position: i + 1, offered: queue[i]!.offered_at !== null };
    },
    leaveQueue(userId) {
      if (!deleteQueueEntry(db, userId)) return false;
      reconcile({ changed: true });
      return true;
    },
    touch(userId) {
      // As in setStreaming: contact does not renew a place that has already timed out. An open stream has no timeout.
      if (!streaming.has(userId)) safeReconcile();
      touchQueueEntry(db, userId, clock.now());
    },
    setStreaming(userId, open) {
      if (open) {
        // A contact timeout already due applies first: opening a stream does not renew it (S-18, A-4).
        reconcile();
        streaming.add(userId);
      } else {
        streaming.delete(userId);
        touchQueueEntry(db, userId, clock.now());
      }
      // The contact timeout starts or stops, so the wake timer changes. A pass that fails is repeated by the heartbeat, and
      // must not leave someone listed as streaming whose stream was then not opened.
      safeReconcile();
    },
    queuePosition(userId) {
      const i = listQueue(db).findIndex((q) => q.user_id === userId);
      return i === -1 ? null : i + 1;
    },
    streamingUsers: () => [...streaming],
    cardShowing: (seat = view()) => cardShowing(seat),
    agentsMayResume: () => idleSince !== null && clock.now() - idleSince >= RESUME_AFTER_MS,
    imHere(userId) {
      reconcile();
      const v = seatFor(seats(), userId);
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
      const v = seatFor(seats(), userId);
      throwIfMaintenance(phaseOf(v));
      const t = v.turn;
      const noCard = () => new ApiError("invalid_state", "There is no card to answer.", { reason: "no_card" });
      if (t?.kind !== "booked" || t.holderUserId !== userId) throw noCard();
      if (!isStillHere(t)) {
        if (!cardShowing(v)) throw noCard();
        db.run("UPDATE turns SET still_here_at = ? WHERE id = ?", clock.now(), t.id);
        reconcile({ changed: true });
      }
      return { quietReleaseAt: deadlines(seatFor(seats(), userId)).quietReleaseAt };
    },
    cancelBooking(bookingId, by, actor) {
      reconcile();
      // Read after the reconcile, so the audited state includes transitions already due.
      const b = getBooking(db, bookingId);
      if (!b || (by.kind === "owner" && b.owner_user_id !== by.userId)) throw new ApiError("not_found", "Booking not found.");
      if (b.state !== "scheduled" && b.state !== "active") {
        const why =
          b.state === "cancelled" ? "This booking is already cancelled." : b.state === "no_show" ? "This booking was missed, so it can no longer be cancelled." : "This booking can no longer be cancelled.";
        throw new ApiError("invalid_state", why, { reason: "not_cancellable" });
      }
      const e = attached();
      // Every cancellation of a running booking ends its turn: a booked turn whose booking is gone has no end.
      const running = e.open().find((t) => bookingIdOf(t) === b.id);
      if (running && by.kind === "owner") {
        e.release(by.userId, running.id);
      } else {
        db.transaction(() => {
          // Before its start nothing is charged (PA-25): ended_at precedes start_at.
          // Never after its end (owner decision).
          finishBooking(db, b.id, "cancelled", Math.min(clock.now(), b.end_at), by.kind, by.userId);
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
        if (by.kind === "admin") notify(b.owner_user_id, { type: "booking_cancelled", booking_id: b.id, by: by.kind });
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
      const running = e.open().map((t) => ({ id: t.id, bookingId: bookingIdOf(t) }));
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
          const turn = running.find((t) => t.bookingId === c.id);
          if (turn) e.endTurn(turn.id, "booking_cancelled");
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
