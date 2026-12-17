export type TimerId = number;

/** The same shape as the service's clock (service/src/clock.ts), so tests use its FakeClock. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerId;
  clearTimeout(id: TimerId): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => Number(setTimeout(fn, ms)),
  clearTimeout: (id) => clearTimeout(id),
};

/** Settles with the promise's result, or with `undefined` when it has not settled after `ms` on the clock. */
export function within<T>(clock: Clock, promise: Promise<T>, ms: number): Promise<{ value: T } | { error: unknown } | undefined> {
  return new Promise((resolve) => {
    const timer = clock.setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => (clock.clearTimeout(timer), resolve({ value })),
      (error: unknown) => (clock.clearTimeout(timer), resolve({ error })),
    );
  });
}
