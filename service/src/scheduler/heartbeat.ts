import type { Clock, TimerId } from "../clock";
import type { Db } from "../db/sqlite";
import type { PauseLedger } from "./pause";

export const HEARTBEAT_INTERVAL_MS = 5_000; // PA-22

export interface Heartbeat {
  beat(): void;
  /** Beats now and every HEARTBEAT_INTERVAL_MS, calling onTick after each timed beat. */
  start(onTick?: () => void): void;
  /** A graceful stop writes a final beat; a crash stop leaves the last one. */
  stop(opts: { graceful: boolean }): void;
}

export function createHeartbeat(db: Db, clock: Clock): Heartbeat {
  let timer: TimerId | null = null;
  const beat = () => void db.run("UPDATE scheduler_state SET heartbeat_at = ? WHERE id = 1", clock.now());
  return {
    beat,
    start(onTick) {
      if (timer !== null) return;
      const tick = () => {
        timer = clock.setTimeout(tick, HEARTBEAT_INTERVAL_MS);
        // A timer callback must never throw (Bun exits). A missed beat only lengthens the gap the next restart
        // records, and onTick's owner logs its own errors.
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
