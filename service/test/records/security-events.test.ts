import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { countSecurityEvents, listSecurityEvents, recordSecurityEvent } from "../../src/records/security-events";
import { FakeClock } from "../support/fake-clock";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

const MIN = 60_000;
let db: Db;
let clock: FakeClock;

beforeEach(() => {
  db = openTestDb().db;
  clock = new FakeClock();
});
afterEach(cleanupTestDbs);

test("counts by type, window and account and reports the oldest", () => {
  const t0 = clock.now();
  recordSecurityEvent(db, clock, "enroll_no_match", null); // outside the window below
  clock.advance(10 * MIN);
  const t1 = clock.now();
  recordSecurityEvent(db, clock, "enroll_bad_code", 1);
  clock.advance(MIN);
  recordSecurityEvent(db, clock, "enroll_code_missing", 2);
  recordSecurityEvent(db, clock, "enroll_rate_limited", null);
  recordSecurityEvent(db, clock, "enroll_bad_code", 1);

  const failures = ["enroll_no_match", "enroll_bad_code", "enroll_code_missing"] as const;
  expect(countSecurityEvents(db, { types: [...failures], since: t0 })).toEqual({ count: 4, oldestAt: t0 });
  expect(countSecurityEvents(db, { types: [...failures], since: t0 + 1 })).toEqual({ count: 3, oldestAt: t1 });
  expect(countSecurityEvents(db, { types: [...failures], since: t0, userId: 1 })).toEqual({ count: 2, oldestAt: t1 });
  expect(countSecurityEvents(db, { types: ["enroll_rate_limited"], since: t0 })).toEqual({ count: 1, oldestAt: t1 + MIN });
  expect(countSecurityEvents(db, { types: [...failures], since: clock.now() + 1 })).toEqual({ count: 0, oldestAt: null });
  expect(countSecurityEvents(db, { types: [], since: t0 })).toEqual({ count: 0, oldestAt: null });
});

test("lists newest first with parsed details, up to the limit", () => {
  recordSecurityEvent(db, clock, "enroll_no_match", null);
  clock.advance(MIN);
  recordSecurityEvent(db, clock, "enroll_rate_limited", 4, { limit: "service", retry_after_seconds: 30 });
  expect(listSecurityEvents(db, { limit: 10 })).toEqual([
    { id: 2, at: clock.now(), type: "enroll_rate_limited", user_id: 4, details: { limit: "service", retry_after_seconds: 30 } },
    { id: 1, at: clock.now() - MIN, type: "enroll_no_match", user_id: null, details: {} },
  ]);
  expect(listSecurityEvents(db, { limit: 1 }).map((e) => e.id)).toEqual([2]);
});
