import { afterEach, beforeEach, expect, test } from "bun:test";

/** PA-512: the start plugin with a made-up window and a clock that runs as fast as the plugin waits. */
const real = { setTimeout: globalThis.setTimeout, now: Date.now };
let now = 0;
let events: Array<{ at: number; run: () => void }> = [];
beforeEach(() => {
  now = 0;
  events = [];
  Date.now = () => now;
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    now += ms;
    for (const e of events.filter((e) => e.at <= now)) events.splice(events.indexOf(e), 1), e.run();
    // A wait without an end fails its test and does not hang it.
    if (now < 3_600_000) queueMicrotask(fn);
  }) as never;
});
afterEach(() => {
  globalThis.setTimeout = real.setTimeout;
  Date.now = real.now;
});

const MISSING = "The lab's model did not load. A prompt now goes to the model named below the input.";
let copies = 0;
async function start(ready: string[] = []) {
  // Each window of OpenCode loads the plugin once.
  const path = `../config/irl-start/tui.js?${++copies}`;
  const plugin = (await import(path)).default;
  const x = { ready, started: [...ready], folder: "one" as string | undefined, text: "", route: { type: "home" } as object, sent: [] as string[], toasts: [] as string[], destroyed: false };
  const has = (at: { directory: string }) => x.ready.includes(at.directory);
  let layer: { enabled: () => boolean; commands: Array<{ id: string; run: () => void }> };
  const ctx = {
    get location() {
      // OpenCode names no folder while it still opens one.
      return x.folder === undefined ? undefined : { directory: x.folder };
    },
    client: { plugin: { list: async (o: { location: { directory: string } }) => ({ data: x.started.includes(o.location.directory) ? [{ id: "irl.start" }] : [] }) } },
    data: {
      location: {
        default: () => ({ directory: "one" }),
        sync: async () => {},
        config: { list: () => ({}) },
        agent: { list: () => [{ id: "build" }] },
        model: { list: (at: { directory: string }) => [{ providerID: "opencode" }, ...(has(at) ? [{ providerID: "irl" }] : [])] },
      },
    },
    renderer: {
      get isDestroyed() {
        return x.destroyed;
      },
      get currentFocusedEditor() {
        return { plainText: x.text };
      },
    },
    ui: { toast: { show: (t: { message: string }) => void x.toasts.push(t.message) }, router: { current: () => x.route } },
    keymap: { layer: (make: () => typeof layer) => void (layer = make()), dispatch: (id: string) => void x.sent.push(`${id}: ${x.text} in ${x.folder}`) },
  };
  return {
    x,
    setup: () => plugin.setup(ctx) as Promise<void>,
    /** False when the key goes on to OpenCode. */
    enter: () => layer.enabled() && (layer.commands.find((c) => c.id === "input.submit")!.run(), true),
    at: (seconds: number, run: () => void) => void events.push({ at: now + seconds * 1000, run }),
    enterToQueue: () => layer.commands.find((c) => c.id === "prompt.queue")!.run(),
    /** Until nothing waits any more. */
    settle: () => new Promise<void>((done) => real.setTimeout(done, 30)),
  };
}

test("the first input waits for the lab's model, however long OpenCode starts", async () => {
  const w = await start();
  w.at(300, () => w.x.ready.push("one"));
  await w.setup();
  expect(now).toBeWithin(300_000, 300_200);
  expect(w.x.toasts).toEqual([]);
  expect(w.enter()).toBe(false);
});

test("the first input shows soon without the lab's model once all plugins have started, and the person is told", async () => {
  const w = await start();
  w.at(4, () => w.x.started.push("one"));
  await w.setup();
  expect(now).toBeWithin(7000, 7300);
  expect(w.x.toasts).toEqual([MISSING]);
  expect(w.enter()).toBe(false);
});

test("the first input does not wait when OpenCode ends", async () => {
  const w = await start();
  w.at(1, () => (w.x.destroyed = true));
  await w.setup();
  expect(now).toBeLessThan(1200);
});

test("OpenCode sets up all its plugins again when one is added: the window does not wait again, and an early Enter stays", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.x.text = "hello";
  w.at(3, () => w.x.ready.push("two"));
  w.enter();
  await w.setup();
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual(["prompt.submit: hello in two"]);
});

test("an Enter in a folder that still loads is sent once the lab's model is there", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.x.text = "hello";
  w.at(3, () => w.x.ready.push("two"));
  expect(w.enter()).toBe(true);
  expect(w.enter()).toBe(true);
  await w.settle();
  expect(w.x.sent).toEqual(["prompt.submit: hello in two"]);
});

test("an Enter is kept while OpenCode still opens the folder, which it does not name yet", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = undefined;
  w.x.text = "hello";
  w.at(10, () => (w.x.folder = "two"));
  w.at(15, () => w.x.ready.push("two"));
  expect(w.enter()).toBe(true);
  await w.settle();
  expect(w.x.sent).toEqual(["prompt.submit: hello in two"]);
  expect(w.x.toasts).toEqual([]);
});

test("a folder that never opens is not waited for once the person has left it", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = undefined;
  w.x.text = "hello";
  w.at(10, () => ((w.x.folder = "three"), (w.x.route = { type: "session", sessionID: "s3" })));
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual([]);
  expect(now).toBeLessThan(20_000);
});

test("a second Enter sends the text as it is then", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.at(1, () => ((w.x.text = "fix the tests"), w.enter()));
  w.at(3, () => w.x.ready.push("two"));
  w.x.text = "fix";
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual(["prompt.submit: fix the tests in two"]);
});

test("a text that was changed after the Enter is not sent", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.at(1, () => (w.x.text = "fix the te"));
  w.at(3, () => w.x.ready.push("two"));
  w.x.text = "fix";
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual([]);
});

test("an Enter is not sent in another folder than its own", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.at(1, () => (w.x.folder = "one"));
  w.at(3, () => w.x.ready.push("two"));
  w.x.text = "delete the old tests";
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual([]);
});

test("an Enter is not sent in another conversation than its own", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.at(1, () => (w.x.route = { type: "session", sessionID: "s2" }));
  w.at(3, () => w.x.ready.push("two"));
  w.x.text = "go on";
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual([]);
});

test("a prompt for the queue stays one", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.at(3, () => w.x.ready.push("two"));
  w.x.text = "later";
  w.enterToQueue();
  await w.settle();
  expect(w.x.sent).toEqual(["prompt.queue: later in two"]);
});

test("without the lab's model an Enter is not sent, the person is told, and the next one is OpenCode's", async () => {
  const w = await start(["one"]);
  await w.setup();
  w.x.folder = "two";
  w.x.text = "hello";
  w.at(1, () => w.x.started.push("two"));
  w.enter();
  await w.settle();
  expect(w.x.sent).toEqual([]);
  expect(w.x.toasts).toEqual([MISSING]);
  expect(w.enter()).toBe(false);
});
