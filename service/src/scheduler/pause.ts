import type { Clock } from "../clock";
import type { Db } from "../db/sqlite";

export type OutageKind = "service" | "model";

export interface Outage {
  id: number;
  kind: OutageKind;
  startedAt: number;
  endedAt: number | null;
}

/** Outages pause the timers (S-22): active time is wall time minus the union of outages, an open one running to now. */
export interface PauseLedger {
  isPaused(): boolean;
  /** Does nothing if an outage of this kind is already open. */
  open(kind: OutageKind, at: number): void;
  close(kind: OutageKind, at: number): void;
  /** An outage that is already over, in one write. */
  record(kind: OutageKind, from: number, to: number): void;
  activeElapsed(fromWall: number, toWall: number): number;
  overlap(fromWall: number, toWall: number): number;
  /** null while paused, else now once the duration has elapsed, else when it will elapse if nothing else pauses. */
  dueAt(anchorWall: number, durationMs: number): number | null;
  outages(fromWall: number, toWall: number): Outage[];
}

interface OutageRow {
  id: number;
  kind: OutageKind;
  started_at: number;
  ended_at: number | null;
}

/** An in-memory copy of the outages table, written through to it. */
export function createPauseLedger(db: Db, clock: Clock): PauseLedger {
  const list: Outage[] = db
    .all<OutageRow>("SELECT id, kind, started_at, ended_at FROM outages ORDER BY started_at, id")
    .map((r) => ({ id: r.id, kind: r.kind, startedAt: r.started_at, endedAt: r.ended_at }));

  const openOf = (kind: OutageKind) => list.find((o) => o.kind === kind && o.endedAt === null);
  const endOf = (o: Outage) => o.endedAt ?? clock.now();

  const overlap = (from: number, to: number): number => {
    // A plain loop, because a year's statistics ask this tens of thousands of times and few outages touch any one span.
    const spans: Array<[start: number, end: number]> = [];
    for (const o of list) {
      const start = Math.max(o.startedAt, from);
      const end = Math.min(endOf(o), to);
      if (end > start) spans.push([start, end]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let reached = -Infinity;
    for (const [s, e] of spans) {
      if (e <= reached) continue;
      total += e - Math.max(s, reached);
      reached = e;
    }
    return total;
  };
  const activeElapsed = (from: number, to: number) => (to > from ? to - from - overlap(from, to) : 0);

  return {
    isPaused: () => list.some((o) => o.endedAt === null),
    open(kind, at) {
      if (openOf(kind)) return;
      const { lastInsertRowid } = db.run("INSERT INTO outages (kind, started_at) VALUES (?, ?)", kind, at);
      list.push({ id: lastInsertRowid, kind, startedAt: at, endedAt: null });
    },
    close(kind, at) {
      const o = openOf(kind);
      if (!o) return;
      // A clock stepped back must not give an outage a negative length.
      const end = Math.max(at, o.startedAt);
      db.run("UPDATE outages SET ended_at = ? WHERE id = ?", end, o.id);
      o.endedAt = end;
    },
    record(kind, from, to) {
      const { lastInsertRowid } = db.run("INSERT INTO outages (kind, started_at, ended_at) VALUES (?, ?, ?)", kind, from, to);
      list.push({ id: lastInsertRowid, kind, startedAt: from, endedAt: to });
    },
    activeElapsed,
    overlap,
    dueAt(anchor, duration) {
      if (list.some((o) => o.endedAt === null)) return null;
      const now = clock.now();
      const elapsed = activeElapsed(anchor, now);
      return elapsed >= duration ? now : now + (duration - elapsed);
    },
    outages: (from, to) => list.filter((o) => o.startedAt < to && endOf(o) > from).map((o) => ({ ...o })),
  };
}
