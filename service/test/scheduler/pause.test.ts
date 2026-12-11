import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { createPauseLedger, type PauseLedger } from "../../src/scheduler/pause";
import { FakeClock } from "../support/fake-clock";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

const MIN = 60_000;
let db: Db;
let clock: FakeClock;
let t0: number;
let ledger: PauseLedger;

beforeEach(() => {
  db = openTestDb().db;
  clock = new FakeClock();
  t0 = clock.now();
  ledger = createPauseLedger(db, clock);
});
afterEach(cleanupTestDbs);

test("activeElapsed subtracts outage overlap", () => {
  ledger.open("model", t0 + 10 * MIN);
  ledger.close("model", t0 + 15 * MIN);
  expect(ledger.activeElapsed(t0, t0 + 20 * MIN)).toBe(15 * MIN);
  expect(ledger.overlap(t0, t0 + 20 * MIN)).toBe(5 * MIN);
});

test("overlapping service and model outages count once", () => {
  // The later-starting outage is recorded first.
  ledger.open("model", t0 + 10 * MIN);
  ledger.close("model", t0 + 20 * MIN);
  ledger.open("service", t0 + 5 * MIN);
  ledger.close("service", t0 + 15 * MIN);
  expect(ledger.overlap(t0, t0 + 30 * MIN)).toBe(15 * MIN);
  expect(ledger.activeElapsed(t0, t0 + 30 * MIN)).toBe(15 * MIN);
});

test("an open outage pauses: dueAt returns null and resumes extended by its length", () => {
  clock.advance(4 * MIN);
  ledger.open("model", clock.now());
  expect(ledger.isPaused()).toBe(true);
  ledger.open("model", clock.now() + MIN); // idempotent per kind
  clock.advance(5 * MIN);
  expect(ledger.dueAt(t0, 10 * MIN)).toBeNull();
  ledger.close("model", clock.now());
  expect(ledger.isPaused()).toBe(false);
  expect(ledger.dueAt(t0, 10 * MIN)).toBe(t0 + 15 * MIN);
  expect(db.all("SELECT * FROM outages")).toHaveLength(1);
});

test("dueAt returns now when the duration has already elapsed", () => {
  clock.advance(12 * MIN);
  expect(ledger.dueAt(t0, 10 * MIN)).toBe(clock.now());
  expect(ledger.dueAt(t0, 12 * MIN)).toBe(clock.now());
  expect(ledger.dueAt(t0, 13 * MIN)).toBe(clock.now() + MIN);
  // While paused every deadline is null, even one already elapsed; once resumed it is due at once.
  ledger.open("model", clock.now());
  clock.advance(MIN);
  expect(ledger.dueAt(t0, 10 * MIN)).toBeNull();
  expect(ledger.dueAt(t0, 12 * MIN)).toBeNull();
  expect(ledger.dueAt(t0, 13 * MIN)).toBeNull();
  ledger.close("model", clock.now());
  expect(ledger.dueAt(t0, 10 * MIN)).toBe(clock.now());
  expect(ledger.dueAt(t0, 12 * MIN)).toBe(clock.now());
  expect(ledger.dueAt(t0, 13 * MIN)).toBe(clock.now() + MIN);
});

test("a reversed span counts as zero", () => {
  ledger.open("service", t0);
  ledger.close("service", t0 + 30);
  expect(ledger.activeElapsed(t0 + 20, t0 + 10)).toBe(0);
  expect(ledger.overlap(t0 + 20, t0 + 10)).toBe(0);
  expect(ledger.activeElapsed(t0 + 10, t0 + 10)).toBe(0);
});

test("outages load from the database when the ledger is created", () => {
  ledger.open("service", t0 + MIN);
  ledger.close("service", t0 + 2 * MIN);
  ledger.open("model", t0 + 3 * MIN);
  clock.advance(5 * MIN);
  const reloaded = createPauseLedger(db, clock);
  expect(reloaded.isPaused()).toBe(true);
  expect(reloaded.outages(t0, clock.now())).toEqual([
    { id: expect.any(Number), kind: "service", startedAt: t0 + MIN, endedAt: t0 + 2 * MIN },
    { id: expect.any(Number), kind: "model", startedAt: t0 + 3 * MIN, endedAt: null },
  ]);
  // The open outage runs to now.
  expect(reloaded.overlap(t0, clock.now())).toBe(3 * MIN);
  expect(reloaded.outages(t0 + 2 * MIN, t0 + 3 * MIN)).toEqual([]);
  // ...and no further, even for a span that runs past now.
  expect(reloaded.overlap(t0, clock.now() + 10 * MIN)).toBe(3 * MIN);
  expect(reloaded.outages(clock.now() + MIN, clock.now() + 2 * MIN)).toEqual([]);
});
