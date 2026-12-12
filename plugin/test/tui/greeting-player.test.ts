import { expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { createGreetingPlayer } from "../../src/tui/greeting-player";

const TEXT = "Hello again, Person A";

test("D-52: the line is typed over one second with a cursor, then stays as plain words", () => {
  const clock = new FakeClock();
  const p = createGreetingPlayer(clock, createSignal);
  p.play(TEXT, true);
  expect(p.line()).toBe("▌");
  clock.advance(500);
  expect(p.line()).toBe(`${TEXT.slice(0, 10)}▌`);
  clock.advance(500);
  expect(p.line()).toBe(TEXT);
  expect(clock.timerDelays()).toEqual([]);
});

test("any key finishes the line at once", () => {
  const clock = new FakeClock();
  const p = createGreetingPlayer(clock, createSignal);
  p.play(TEXT, true);
  clock.advance(200);
  p.finish();
  expect(p.line()).toBe(TEXT);
  expect(clock.timerDelays()).toEqual([]);
  // A key after the line is whole changes nothing.
  p.finish();
  expect(p.line()).toBe(TEXT);
});

test("typing off shows the line at once, and the same line is never typed twice in a run", () => {
  const clock = new FakeClock();
  const p = createGreetingPlayer(clock, createSignal);
  p.play(TEXT, false);
  expect(p.line()).toBe(TEXT);
  p.play(TEXT, true);
  expect(p.line()).toBe(TEXT);
  expect(clock.timerDelays()).toEqual([]);
  // A new line, after a sign-in, is typed.
  p.play("Hello, Person B", true);
  expect(p.line()).toBe("▌");
  p.dispose();
  expect(clock.timerDelays()).toEqual([]);
});
