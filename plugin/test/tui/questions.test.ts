import { expect, test } from "bun:test";
import { createQuestions } from "../../src/tui/questions";

test("questions open one at a time, the next a moment after the open one closes, and none after dispose", () => {
  const timers: Array<() => void> = [];
  const q = createQuestions((fn) => void timers.push(fn), () => true);
  const opened: string[] = [];
  const done: Record<string, () => void> = {};
  const question = (name: string) => (d: () => void) => void (opened.push(name), (done[name] = d));
  q.ask(question("profile"));
  q.ask(question("project"));
  expect(opened).toEqual(["profile"]);
  expect(q.isOpen()).toBe(true);
  done.profile!();
  done.profile!();
  expect(opened).toEqual(["profile"]);
  expect(timers).toHaveLength(1);
  timers.shift()!();
  expect(opened).toEqual(["profile", "project"]);
  q.ask(question("later"));
  q.dispose();
  done.project!();
  timers.shift()!();
  expect(opened).toEqual(["profile", "project"]);
  expect(q.isOpen()).toBe(false);
});

test("a question waits while another dialog is on screen, and opens at the next retry once it has closed", () => {
  let dialog = true;
  const q = createQuestions((fn) => fn(), () => !dialog);
  const opened: string[] = [];
  q.ask(() => void opened.push("profile"));
  q.retry();
  expect(opened).toEqual([]);
  expect(q.isOpen()).toBe(false);
  dialog = false;
  q.retry();
  expect(opened).toEqual(["profile"]);
  q.retry();
  expect(opened).toEqual(["profile"]);
});

test("a question waits until it is ready, and holds back no other question", () => {
  let ready = false;
  const q = createQuestions((fn) => fn(), () => true);
  const opened: string[] = [];
  q.ask((done) => (opened.push("project"), done()), () => ready);
  q.ask((done) => (opened.push("command"), done()));
  q.retry();
  expect(opened).toEqual(["command"]);
  ready = true;
  q.retry();
  expect(opened).toEqual(["command", "project"]);
});

test("a question whose dialog another one replaced is asked again once it is ready, and one the person closed is not", () => {
  let dialog = false;
  let ready = true;
  const timers: Array<() => void> = [];
  const q = createQuestions((fn) => void timers.push(fn), () => !dialog);
  let opened = 0;
  let done = () => {};
  q.ask((d) => void (opened++, (done = d)), () => ready);
  // A card closes the question's dialog by opening over it.
  dialog = true;
  done();
  timers.shift()!();
  expect(q.isOpen()).toBe(false);
  dialog = false;
  ready = false;
  q.retry();
  expect(opened).toBe(1);
  ready = true;
  q.retry();
  expect(opened).toBe(2);
  // The person closes it.
  done();
  timers.shift()!();
  q.retry();
  expect(opened).toBe(2);
});

test("a question that throws or rejects counts as answered, so the next one still opens", async () => {
  const q = createQuestions((fn) => fn(), () => true);
  const opened: string[] = [];
  q.ask(() => {
    throw new Error("failed");
  });
  q.ask(async () => {
    opened.push("rejects");
    throw new Error("failed");
  });
  q.ask(() => void opened.push("last"));
  expect(opened).toEqual(["rejects"]);
  await Bun.sleep(0);
  expect(opened).toEqual(["rejects", "last"]);
});
