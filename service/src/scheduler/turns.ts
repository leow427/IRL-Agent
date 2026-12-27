import type { Clock } from "../clock";
import type { Db } from "../db/sqlite";
import { singleHolderWalkUp } from "./walk-up";
import type { Admission, AdmissionDecision, AdmissionRule, Turn, TurnEndReason, TurnEvent, TurnKind } from "./types";

export interface TurnEngine {
  /** Every open turn, the longest first: at most one for each person. */
  open(): Turn[];
  /** The person's open turn, or without a person the one that has been open longest. */
  current(userId?: number): Turn | null;
  admit(userId: number): Admission;
  isCurrent(turnId: number): boolean;
  /** Ends the person's turn, or only the turn `turnId` when the caller has checked which one it is. */
  release(userId: number, turnId?: number): Turn | null;
  /** `at` dates the end earlier than now; a later `at` is now. */
  endTurn(turnId: number, reason: TurnEndReason, opts?: { abortInflight?: boolean; at?: number }): Turn | null;
  /**
   * Ends the turn and starts its holder's next one at `now`, both or neither, so that nobody is told that they keep a
   * machine they have lost. No admission rule is asked: the caller has decided on its view at `now`.
   */
  replaceTurn(turnId: number, reason: TurnEndReason, next: { kind: TurnKind; endedAt?: number; now: number }): void;
  /** Returns an untrack function, safe to call more than once and after abortInflight. */
  trackInflight(turnId: number, abort: () => void): () => void;
  inflight(turnId: number): number;
  /** Calls and removes every abort tracked for the turn; returns how many it called (A-1). */
  abortInflight(turnId: number): number;
  subscribe(listener: (e: TurnEvent) => void): () => void;
}

interface TurnRow {
  id: number;
  holder_user_id: number;
  kind: TurnKind;
  started_at: number;
  ended_at: number | null;
  end_reason: TurnEndReason | null;
  last_request_at: number | null;
}

const toTurn = (r: TurnRow): Turn => ({
  id: r.id,
  holderUserId: r.holder_user_id,
  kind: r.kind,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  endReason: r.end_reason,
  lastRequestAt: r.last_request_at,
});

/**
 * The single in-memory view of the holders (section 8.1). Every state change is written in a transaction, and memory,
 * events and aborts follow only once the outermost transaction commits, so a caller's rollback (a failing
 * userDisabled hook) leaves them matching the database.
 */
export function createTurnEngine(deps: { db: Db; clock: Clock; rules: AdmissionRule[]; beforeAdmit?: () => void }): TurnEngine {
  const { db, clock, rules } = deps;
  // The restart restore (section 4.5).
  let open = db.all<TurnRow>("SELECT * FROM turns WHERE ended_at IS NULL ORDER BY started_at, id").map(toTurn);
  const current = (userId?: number) => (userId === undefined ? open[0] : open.find((t) => t.holderUserId === userId)) ?? null;
  const listeners = new Set<(e: TurnEvent) => void>();
  const tracked = new Map<number, Set<{ abort: () => void }>>();
  let inBeforeAdmit = false;

  const emit = (e: TurnEvent) => {
    for (const l of [...listeners]) l(e);
  };

  const decide = (userId: number, now: number): AdmissionDecision => {
    for (const rule of rules) {
      const d = rule({ now, userId, current: current(userId) ?? current() });
      if (d) return d;
    }
    throw new Error("no admission rule decided");
  };

  /** Inside the caller's transaction. */
  const start = (userId: number, kind: TurnKind, now: number): Turn => {
    const { lastInsertRowid: id } = db.run("INSERT INTO turns (holder_user_id, kind, started_at, last_request_at) VALUES (?, ?, ?, ?)", userId, kind, now, now);
    const turn: Turn = { id, holderUserId: userId, kind, startedAt: now, endedAt: null, endReason: null, lastRequestAt: now };
    db.afterCommit(() => {
      open = [...open, turn];
      emit({ type: "turn_started", turn });
    });
    return turn;
  };

  const engine: TurnEngine = {
    open: () => open,

    current,

    admit(userId) {
      // A-4: before reading any state and outside the transaction; a nested admit() skips it.
      if (deps.beforeAdmit && !inBeforeAdmit) {
        inBeforeAdmit = true;
        try {
          deps.beforeAdmit();
        } finally {
          inBeforeAdmit = false;
        }
      }
      // Synchronous from the decision to the insert, so two requests cannot both take the last seat (turns_one_open_each keeps
      // a person to one turn whatever happens here).
      return db.transaction((): Admission => {
        const now = clock.now();
        const d = decide(userId, now);
        if (d.action === "refuse") {
          const { code, reason, freeAt, freeAtMayMove, queuePosition } = d;
          return { ok: false, code, reason, freeAt, freeAtMayMove, queuePosition, holderUserId: d.holderUserId === undefined ? (current()?.holderUserId ?? null) : d.holderUserId };
        }
        if (d.action === "admit") {
          const own = current(userId);
          if (!own) throw new Error("admission rule admitted with no open turn");
          // S-24: every admitted request is activity.
          db.run("UPDATE turns SET last_request_at = ? WHERE id = ?", now, own.id);
          const turn: Turn = { ...own, lastRequestAt: now };
          db.afterCommit(() => {
            if (!engine.isCurrent(turn.id)) return;
            open = open.map((t) => (t.id === turn.id ? turn : t));
            emit({ type: "request_admitted", turn });
          });
          return { ok: true, turn, started: false };
        }
        return { ok: true, turn: start(userId, d.kind, now), started: true };
      });
    },

    isCurrent: (turnId) => open.some((t) => t.id === turnId),

    release(userId, turnId) {
      // A-4: a turn whose end is already due ends for that reason, not as released.
      deps.beforeAdmit?.();
      // PA-21: a released holder's reply in progress continues.
      const own = current(userId);
      return own && (turnId ?? own.id) === own.id ? engine.endTurn(own.id, "released") : null;
    },

    endTurn(turnId, reason, opts) {
      return db.transaction(() => {
        const end = Math.min(opts?.at ?? Infinity, clock.now());
        // Never before its start, even when the clock was set back meanwhile.
        if (db.run("UPDATE turns SET ended_at = MAX(?, started_at), end_reason = ? WHERE id = ? AND ended_at IS NULL", end, reason, turnId).changes === 0) return null;
        const turn = toTurn(db.get<TurnRow>("SELECT * FROM turns WHERE id = ?", turnId)!);
        db.afterCommit(() => {
          open = open.filter((t) => t.id !== turnId);
          // A throwing listener must not keep a disabled holder's replies running.
          try {
            emit({ type: "turn_ended", turn });
          } finally {
            if (opts?.abortInflight) engine.abortInflight(turnId);
          }
        });
        return turn;
      });
    },

    replaceTurn(turnId, reason, next) {
      db.transaction(() => {
        const ended = engine.endTurn(turnId, reason, { at: next.endedAt });
        if (ended) start(ended.holderUserId, next.kind, next.now);
      });
    },

    trackInflight(turnId, abort) {
      const entry = { abort };
      let set = tracked.get(turnId);
      if (!set) tracked.set(turnId, (set = new Set()));
      set.add(entry);
      return () => {
        const s = tracked.get(turnId);
        if (!s?.delete(entry) || s.size > 0) return;
        tracked.delete(turnId);
        emit({ type: "inflight_drained", turnId, at: clock.now() });
      };
    },

    inflight: (turnId) => tracked.get(turnId)?.size ?? 0,

    abortInflight(turnId) {
      const set = tracked.get(turnId);
      if (!set) return 0;
      // Removed first, so an abort that untracks itself is a no-op.
      tracked.delete(turnId);
      // Every abort runs even if one throws; the first error is rethrown after the drain.
      let failed = false;
      let first: unknown;
      for (const { abort } of set) {
        try {
          abort();
        } catch (e) {
          if (!failed) [failed, first] = [true, e];
        }
      }
      emit({ type: "inflight_drained", turnId, at: clock.now() });
      if (failed) throw first;
      return set.size;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return engine;
}

/**
 * The ctx.hooks.userDisabled entry: disabling an account ends its turn and aborts its replies at once (PA-21),
 * including replies still running from a turn it released earlier. Runs inside disableUser's transaction, so every
 * abort waits for the commit. Reads ctx.turns at call time, so it follows an engine that replaces the startup one.
 */
export const endTurnOnDisable =
  (ctx: { db: Db; turns: TurnEngine }) =>
  (userId: number): void => {
    // shortcut: scans the account's whole turn history, fine while disabling is a rare admin action; bound it by the engine's tracked turns if it becomes frequent.
    for (const { id } of ctx.db.all<{ id: number }>("SELECT id FROM turns WHERE holder_user_id = ? AND ended_at IS NOT NULL", userId)) {
      if (ctx.turns.inflight(id) > 0) ctx.db.afterCommit(() => void ctx.turns.abortInflight(id));
    }
    const t = ctx.turns.current(userId);
    if (t) ctx.turns.endTurn(t.id, "account_disabled", { abortInflight: true });
  };

/** Builds the Phase 1 engine for ctx and registers its disable hook; main.ts, setup and the test harness all use it. */
export function installTurns<C extends { db: Db; clock: Clock; hooks: { userDisabled: Array<(userId: number) => void> } }>(ctx: C): C & { turns: TurnEngine } {
  const withTurns = Object.assign(ctx, { turns: createTurnEngine({ db: ctx.db, clock: ctx.clock, rules: [singleHolderWalkUp] }) });
  withTurns.hooks.userDisabled.push(endTurnOnDisable(withTurns));
  return withTurns;
}
