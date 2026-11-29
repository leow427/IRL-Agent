/** Monotonic milliseconds. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => performance.now() };

export class FakeClock implements Clock {
  private t: number;
  constructor(startMs = 0) {
    this.t = startMs;
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}
