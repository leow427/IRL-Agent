import type { Clock, TimerId } from "../../src/clock";

export class FakeClock implements Clock {
  private t: number;
  private nextId = 1;
  private timers = new Map<TimerId, { due: number; fn: () => void }>();

  constructor(start: number = Date.UTC(2026, 11, 1, 15, 0, 0)) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): TimerId {
    const id = this.nextId++;
    this.timers.set(id, { due: this.t + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(id: TimerId): void {
    this.timers.delete(id);
  }

  /** Moves time forward, firing due timers in time order (ties in scheduling order), including ones they schedule. */
  advance(ms: number): void {
    const target = this.t + ms;
    for (;;) {
      let next: [TimerId, { due: number; fn: () => void }] | undefined;
      // Map keeps insertion order and ids rise, so the first minimum is the earliest scheduled.
      for (const entry of this.timers) if (entry[1].due <= target && (!next || entry[1].due < next[1].due)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].due;
      next[1].fn();
    }
    this.t = target;
  }

  pendingTimers(): number {
    return this.timers.size;
  }
}
