import { expect, test } from "bun:test";
import { systemClock } from "../src/clock";
import { FakeClock } from "./support/fake-clock";

test("FakeClock defaults to 2026-12-01 15:00 UTC", () => {
  expect(new FakeClock().now()).toBe(Date.UTC(2026, 11, 1, 15, 0, 0));
});

test("FakeClock fires timers in order and only when due", () => {
  const c = new FakeClock(0);
  const seen: number[] = [];
  c.setTimeout(() => seen.push(2), 200);
  c.setTimeout(() => seen.push(1), 100);
  c.advance(150);
  expect(seen).toEqual([1]);
  c.advance(50);
  expect(seen).toEqual([1, 2]);
  expect(c.now()).toBe(200);
});

test("cleared timers never fire", () => {
  const c = new FakeClock(0);
  let fired = false;
  const id = c.setTimeout(() => (fired = true), 100);
  expect(c.pendingTimers()).toBe(1);
  c.clearTimeout(id);
  expect(c.pendingTimers()).toBe(0);
  c.advance(1000);
  expect(fired).toBe(false);
});

test("timers scheduled by fired timers fire within the same advance, at their own time", () => {
  const c = new FakeClock(0);
  const seen: [string, number][] = [];
  c.setTimeout(() => {
    seen.push(["a", c.now()]);
    c.setTimeout(() => seen.push(["b", c.now()]), 50);
  }, 100);
  c.setTimeout(() => seen.push(["c", c.now()]), 160);
  c.advance(200);
  expect(seen).toEqual([["a", 100], ["b", 150], ["c", 160]]);
  expect(c.now()).toBe(200);
});

test("timers due at the same time fire in scheduling order", () => {
  const c = new FakeClock(0);
  const seen: number[] = [];
  c.setTimeout(() => seen.push(1), 10);
  c.setTimeout(() => seen.push(2), 10);
  c.advance(10);
  expect(seen).toEqual([1, 2]);
});

test("systemClock schedules and clears real timers", async () => {
  expect(Math.abs(systemClock.now() - Date.now())).toBeLessThan(1000);
  let fired = false;
  systemClock.clearTimeout(systemClock.setTimeout(() => (fired = true), 1));
  await new Promise<void>((r) => systemClock.setTimeout(r, 5));
  expect(fired).toBe(false);
});

test("jump moves time without firing; the next advance fires overdue timers at the current time and now() never decreases", () => {
  const c = new FakeClock(0);
  const seen: number[] = [];
  c.setTimeout(() => seen.push(c.now()), 100);
  c.setTimeout(() => seen.push(c.now()), 150);
  c.jump(200);
  expect(seen).toEqual([]);
  expect(c.now()).toBe(200);
  c.advance(10);
  expect(seen).toEqual([200, 200]);
  expect(c.now()).toBe(210);
  expect(c.timerDelays()).toEqual([]);
});
