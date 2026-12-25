import type { Clock, TimerId } from "../clock";
import type { Db } from "../db/sqlite";
import type { PauseLedger } from "./pause";

export const HEARTBEAT_INTERVAL_MS = 5_000; // PA-22
/** S-22: a longer time since the last beat's turn is a gap, in which the process hung or the workstation slept. Less is a late timer. */
export const HEARTBEAT_GAP_MS = 3 * HEARTBEAT_INTERVAL_MS;

export interface Heartbeat {
  beat(): void;
  /** Beats now and every HEARTBEAT_INTERVAL_MS, calling onTick after each timed beat. */
  start(onTick?: () => void): void;
  /**
   * Records the time since the last tick as a service outage when it is a gap, as a restart does (PA-22). Every pass of the
   * scheduler calls it first, because a wake timer or a request can run before the late tick. Throws if the write fails.
   */
  checkGap(): void;
  /** A graceful stop writes a final beat; a crash stop leaves the last one. */
  stop(opts: { graceful: boolean }): void;
}

export function createHeartbeat(db: Db, clock: Clock, ledger?: PauseLedger): Heartbeat {
  let timer: TimerId | null = null;
  // When the last tick ran, or null while stopped. In memory, so a beat whose write failed is no gap.
  let tickedAt: number | null = null;
  const checkGap = () => {
    const now = clock.now();
    if (tickedAt === null || now - tickedAt <= HEARTBEAT_GAP_MS) return;
    ledger?.record("service", tickedAt, now);
    tickedAt = now;
  };
  const beat = () => void db.run("UPDATE scheduler_state SET heartbeat_at = ? WHERE id = 1", clock.now());
  return {
    beat,
    checkGap,
    start(onTick) {
      if (timer !== null) return;
      tickedAt = clock.now();
      const tick = () => {
        timer = clock.setTimeout(tick, HEARTBEAT_INTERVAL_MS);
        // A timer callback must never throw (Bun exits). A missed beat only lengthens the gap the next restart
        // records, and onTick's owner logs its own errors.
        try {
          // If its write fails, tickedAt stays and the pass in onTick tries again.
          checkGap();
          tickedAt = clock.now();
        } catch {}
        try {
          beat();
        } catch {}
        try {
          onTick?.();
        } catch {}
      };
      timer = clock.setTimeout(tick, HEARTBEAT_INTERVAL_MS);
      beat();
    },
    stop({ graceful }) {
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      tickedAt = null;
      if (graceful) beat();
    },
  };
}

/**
 * Run at startup, before the heartbeat starts: records the time since the last heartbeat as a service outage (PA-22)
 * and closes any outage left open at that heartbeat. A heartbeat at or after now (the clock moved back)
 * records no gap and closes an open model outage at now.
 */
export function recordRestartGap(db: Db, clock: Clock, ledger: PauseLedger): { downMs: number } {
  const last = db.get<{ heartbeat_at: number | null }>("SELECT heartbeat_at FROM scheduler_state WHERE id = 1")?.heartbeat_at ?? null;
  const now = clock.now();
  if (last === null) return { downMs: 0 };
  if (last >= now) {
    // No gap to record, but a model outage left open would pause the timers while the new monitor reports the model up.
    ledger.close("model", now);
    return { downMs: 0 };
  }
  // shortcut: a rollback here leaves the ledger's memory ahead of the table, harmless because startup then fails.
  db.transaction(() => {
    ledger.close("model", last);
    ledger.close("service", last);
    ledger.open("service", last);
    ledger.close("service", now);
  });
  return { downMs: now - last };
}
