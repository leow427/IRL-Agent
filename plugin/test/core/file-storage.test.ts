import { afterEach, expect, spyOn, test } from "bun:test";
import * as fsp from "node:fs/promises";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { until } from "../../../service/test/support/wait";
import { createFileStorage } from "../../src/core/file-storage";
import { takeOver, withLock } from "../../src/core/file-lock";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

test("PA-65: the state file is owner-only and every read sees another process's write", async () => {
  const dir = join(tempDir(), "data");
  const clock = new FakeClock();
  const a = createFileStorage(dir, clock);
  const b = createFileStorage(dir, clock);
  expect(await b.get("device")).toBeUndefined();
  await a.set("device", "k1");
  expect(await b.get("device")).toBe("k1");
  await b.set("account", { name: "Person A" });
  expect(await a.get("device")).toBe("k1");
  expect(await a.get("account")).toEqual({ name: "Person A" });
  await a.remove("device");
  expect(await b.get("device")).toBeUndefined();
  expect(await b.get("account")).toEqual({ name: "Person A" });
  // Modes do not apply on Windows.
  if (process.platform !== "win32") {
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "state.json")).mode & 0o777).toBe(0o600);
  }
  expect(existsSync(join(dir, "state.lock"))).toBe(false);
});

test("compareAndRemove removes the key only when it still holds the expected value", async () => {
  const s = createFileStorage(tempDir(), new FakeClock());
  await s.set("device", { key: "k1", id: 1 });
  expect(await s.compareAndRemove("device", { key: "k2", id: 1 })).toBe(false);
  expect(await s.get("device")).toEqual({ key: "k1", id: 1 });
  expect(await s.compareAndRemove("device", { key: "k1", id: 1 })).toBe(true);
  expect(await s.get("device")).toBeUndefined();
  expect(await s.compareAndRemove("device", { key: "k1", id: 1 })).toBe(false);
});

test("concurrent writes to different keys are all kept", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const a = createFileStorage(dir, clock);
  const b = createFileStorage(dir, clock);
  // Each waiting writer retries on the fake clock, so time is moved on until all have written.
  let done = false;
  const all = Promise.all([a.set("x", 1), b.set("y", 2), a.set("z", 3)]).then(() => void (done = true));
  while (!done) {
    await until(() => done || clock.pendingTimers() > 0);
    clock.advance(50);
  }
  await all;
  expect(JSON.parse(readFileSync(join(dir, "state.json"), "utf8"))).toEqual({ x: 1, y: 2, z: 3 });
});

test("a held lock is retried every 50 ms and gives up after 5 seconds", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, String(clock.now()));
  let ran = false;
  let failure: unknown;
  const p = withLock(lock, clock, async () => void (ran = true)).catch((e) => void (failure = e));
  for (let t = 0; t < 5000; t += 50) {
    await until(() => clock.pendingTimers() === 1);
    expect(clock.timerDelays()).toEqual([50]);
    clock.advance(50);
  }
  await p;
  expect(ran).toBe(false);
  expect(failure).toEqual(new Error("busy"));
  expect(clock.pendingTimers()).toBe(0);
  // The other holder's lock is left alone.
  expect(existsSync(lock)).toBe(true);
});

test("a waiting caller takes the lock once it is released", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, String(clock.now()));
  const p = withLock(lock, clock, async () => "ran");
  await until(() => clock.pendingTimers() === 1);
  clock.advance(50);
  await until(() => clock.pendingTimers() === 1);
  rmSync(lock);
  clock.advance(50);
  expect(await p).toBe("ran");
  expect(existsSync(lock)).toBe(false);
});

test("a stale lock is taken over by exactly one of two takers", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, String(clock.now()));
  clock.advance(10_001);
  const inside: string[] = [];
  const gate = deferred();
  const run = (name: string) =>
    withLock(lock, clock, async () => {
      inside.push(name);
      await gate.promise;
      inside.push(`${name} done`);
    });
  const both = Promise.all([run("a"), run("b")]);
  // One taker holds the lock, and the other waits on the clock.
  await until(() => inside.length === 1 && clock.pendingTimers() === 1);
  expect(inside.length).toBe(1);
  gate.resolve();
  await until(() => inside.length === 2);
  clock.advance(50);
  await both;
  expect(inside).toHaveLength(4);
  expect(inside[1]).toBe(`${inside[0]} done`);
  expect(existsSync(lock)).toBe(false);
});

test("a lock younger than 10 seconds is not stale", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, String(clock.now()));
  clock.advance(10_000);
  let ran = false;
  const p = withLock(lock, clock, async () => void (ran = true));
  await until(() => clock.pendingTimers() === 1);
  expect(ran).toBe(false);
  expect(readFileSync(lock, "utf8")).toBe(String(clock.now() - 10_000));
  clock.advance(50);
  await p;
  expect(ran).toBe(true);
});

test("a holder whose lock went stale and was taken over leaves the new holder's lock in place", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  const gateA = deferred();
  const gateB = deferred();
  let bInside = false;
  const a = withLock(lock, clock, () => gateA.promise);
  await until(() => existsSync(lock));
  clock.advance(10_001);
  const b = withLock(lock, clock, async () => {
    bInside = true;
    await gateB.promise;
  });
  await until(() => bInside);
  gateA.resolve();
  await a;
  expect(existsSync(lock)).toBe(true);
  gateB.resolve();
  await b;
  expect(existsSync(lock)).toBe(false);
});

test("a lock taken after a wait records the time it was taken, and leaves no temporary file", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, String(clock.now()));
  let recorded = "";
  const p = withLock(lock, clock, async () => void (recorded = readFileSync(lock, "utf8")));
  for (let t = 0; t < 4900; t += 50) {
    await until(() => clock.pendingTimers() === 1);
    clock.advance(50);
  }
  await until(() => clock.pendingTimers() === 1);
  rmSync(lock);
  clock.advance(50);
  await p;
  expect(Number.parseInt(recorded, 10)).toBe(clock.now());
  expect(readdirSync(dir)).toEqual([]);
});

test("an empty lock file is stale once its file time is more than 10 seconds old", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const s = createFileStorage(dir, clock);
  const lock = join(dir, "state.lock");
  writeFileSync(lock, "");
  utimesSync(lock, clock.now() / 1000, clock.now() / 1000);
  // Within 10 seconds the empty lock is held: the write gives up after 5 seconds.
  let failure: unknown;
  const first = s.set("device", "k1").catch((e) => void (failure = e));
  while (failure === undefined) {
    await until(() => failure !== undefined || clock.pendingTimers() === 1);
    if (failure === undefined) clock.advance(50);
  }
  await first;
  expect(failure).toEqual(new Error("busy"));
  clock.advance(5_001);
  await s.set("device", "k1");
  expect(await s.get("device")).toBe("k1");
  expect(existsSync(lock)).toBe(false);
});

test("a takeover that finds a newer lock than the stale one it read leaves it in place", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, "200\nnewer");
  expect(await takeOver(lock, "100\nstale", clock)).toBe(true);
  expect(readFileSync(lock, "utf8")).toBe("200\nnewer");
  expect(readdirSync(dir)).toEqual(["state.lock"]);
  // The stale lock itself is removed.
  expect(await takeOver(lock, "200\nnewer", clock)).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});

test("a damaged state file reads as empty and the next write repairs it", async () => {
  for (const damaged of ["", '{"device": "k', "null", "[1]", "7"]) {
    const dir = tempDir();
    writeFileSync(join(dir, "state.json"), damaged);
    const s = createFileStorage(dir, new FakeClock());
    expect(await s.get("device")).toBeUndefined();
    await s.set("device", "k1");
    expect(JSON.parse(readFileSync(join(dir, "state.json"), "utf8"))).toEqual({ device: "k1" });
  }
});

test("an error thrown inside the lock reaches the caller and leaves no lock file", async () => {
  const dir = tempDir();
  const lock = join(dir, "state.lock");
  const failure = await withLock(lock, new FakeClock(), async () => {
    throw new Error("inside");
  }).catch((e) => e);
  expect(failure).toEqual(new Error("inside"));
  expect(readdirSync(dir)).toEqual([]);
});

test("an existing folder with wider permissions is made owner-only by a write", async () => {
  const dir = join(tempDir(), "data");
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  await createFileStorage(dir, new FakeClock()).set("device", "k1");
  if (process.platform !== "win32") expect(statSync(dir).mode & 0o777).toBe(0o700);
});

test("a failed write removes its temporary file, which holds the whole state", async () => {
  const dir = tempDir();
  const s = createFileStorage(dir, new FakeClock());
  await s.set("device", "k1");
  const spy = spyOn(fsp, "rename").mockImplementationOnce(async () => {
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  });
  try {
    expect(await s.set("account", "A").catch((e) => e.code)).toBe("ENOSPC");
  } finally {
    spy.mockRestore();
  }
  expect(readdirSync(dir).sort()).toEqual(["state.json"]);
  expect(await s.get("device")).toBe("k1");
});

// The real readFile, for spies that act inside a taker's read of the lock and then read for real.
const realReadFile = fsp.readFile;

test("PA-103: a holder that releases during a takeover leaves no lock behind", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  const gate = deferred();
  const holder = withLock(lock, clock, () => gate.promise);
  await until(() => existsSync(lock));
  // A taker that read a stale lock earlier acts now. The live holder releases while the taker reads the lock.
  const spy = spyOn(fsp, "readFile").mockImplementationOnce((async (...args: Parameters<typeof realReadFile>) => {
    gate.resolve();
    await holder;
    return realReadFile(...args);
  }) as typeof realReadFile);
  try {
    expect(await takeOver(lock, "100\nstale", clock)).toBe(true);
  } finally {
    spy.mockRestore();
  }
  expect(readdirSync(dir)).toEqual([]);
  // The next caller takes the lock at once, with no wait for a lock that nobody holds.
  expect(await withLock(lock, clock, async () => "ran")).toBe("ran");
  expect(clock.pendingTimers()).toBe(0);
});

test("PA-103: a lock created during a takeover is never removed by it", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, "100\nstale");
  const gate = deferred();
  let third: Promise<void> | undefined;
  let inside = 0;
  // While the taker reads, the stale lock goes and a third caller takes a fresh lock.
  const spy = spyOn(fsp, "readFile").mockImplementationOnce((async (...args: Parameters<typeof realReadFile>) => {
    rmSync(lock);
    third = withLock(lock, clock, async () => {
      inside++;
      await gate.promise;
    });
    await until(() => inside === 1);
    return realReadFile(...args);
  }) as typeof realReadFile);
  try {
    expect(await takeOver(lock, "100\nstale", clock)).toBe(true);
  } finally {
    spy.mockRestore();
  }
  // The third caller still holds its lock, so another caller waits.
  expect(readFileSync(lock, "utf8")).not.toBe("100\nstale");
  let fourth = false;
  const p = withLock(lock, clock, async () => void (fourth = true));
  await until(() => clock.pendingTimers() === 1);
  expect(fourth).toBe(false);
  gate.resolve();
  await third;
  clock.advance(50);
  await p;
  expect(fourth).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});

test("PA-103: takeovers take turns through the break file, and an old break file is removed", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, "100\nstale");
  writeFileSync(`${lock}.break`, "");
  utimesSync(`${lock}.break`, clock.now() / 1000, clock.now() / 1000);
  // Another taker holds the break file: this one waits and leaves the lock alone.
  expect(await takeOver(lock, "100\nstale", clock)).toBe(false);
  expect(readFileSync(lock, "utf8")).toBe("100\nstale");
  // A break file more than 10 seconds old is left by a taker that died.
  clock.advance(10_001);
  expect(await takeOver(lock, "100\nstale", clock)).toBe(false);
  expect(existsSync(`${lock}.break`)).toBe(false);
  expect(await takeOver(lock, "100\nstale", clock)).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});

test("PA-103: a lock recorded an hour ahead of the clock is stale and taken over", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const lock = join(dir, "state.lock");
  writeFileSync(lock, `${clock.now() + 60 * 60 * 1000}\nahead`);
  expect(await withLock(lock, clock, async () => "ran")).toBe("ran");
  expect(clock.pendingTimers()).toBe(0);
});

test("PA-103: a temporary state file left by a killed write is removed by the next write", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "state.x.tmp"), JSON.stringify({ device: "old-key" }));
  await createFileStorage(dir, new FakeClock()).set("device", "k1");
  expect(readdirSync(dir)).toEqual(["state.json"]);
});
