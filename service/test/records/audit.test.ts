import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { appendAudit, checkAuditChain, GENESIS_HASH, listAudit, pruneAudit, verifyAuditChain } from "../../src/records/audit";
import { FakeClock } from "../support/fake-clock";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

const DAY = 86_400_000;
let db: Db;
let clock: FakeClock;

beforeEach(() => {
  db = openTestDb().db;
  clock = new FakeClock();
});
afterEach(cleanupTestDbs);

const append = (n: number) =>
  Array.from({ length: n }, (_, i) => appendAudit(db, clock, { actor: { kind: "system" }, action: "setting.changed", targetId: String(i) }));

test("each entry links to the previous hash and the first to GENESIS_HASH", () => {
  const a = appendAudit(db, clock, { actor: { kind: "setup" }, action: "setup.admin_created", targetKind: "user", targetId: "1" });
  const b = appendAudit(db, clock, { actor: { kind: "system" }, action: "setting.changed" });
  expect(a.prev_hash).toBe(GENESIS_HASH);
  expect(b.prev_hash).toBe(a.hash);
  expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 2 });
});

test("an empty log verifies", () => {
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 0 });
});

test("appendAudit stores the actor, target and details and returns the stored row", () => {
  const row = appendAudit(db, clock, {
    actor: { kind: "user", userId: 7, deviceId: 3 },
    action: "user.updated",
    targetKind: "user",
    targetId: "9",
    details: { role: "admin", n: 2, ok: true, none: null },
  });
  expect(row).toEqual({
    id: 1,
    at: clock.now(),
    actor_kind: "user",
    actor_user_id: 7,
    actor_device_id: 3,
    action: "user.updated",
    target_kind: "user",
    target_id: "9",
    details: { n: 2, none: null, ok: true, role: "admin" },
    prev_hash: GENESIS_HASH,
    hash: row.hash,
  });
  expect(listAudit(db, { limit: 10 })).toEqual([row]);
});

test("details key order does not change the hash", () => {
  const a = appendAudit(db, clock, { actor: { kind: "system" }, action: "setting.changed", details: { a: 1, b: 2 } });
  const { db: other, cleanup } = openTestDb();
  const b = appendAudit(other, clock, { actor: { kind: "system" }, action: "setting.changed", details: { b: 2, a: 1 } });
  expect(b.hash).toBe(a.hash);
  cleanup();
});

test("the audit log rejects UPDATE", () => {
  append(1);
  expect(() => db.run("UPDATE audit_log SET details = '{}' WHERE id = 1")).toThrow("append-only");
});

test("a deleted middle row breaks the chain at the next row", () => {
  append(3);
  db.run("DELETE FROM audit_log WHERE id = 2");
  expect(verifyAuditChain(db)).toEqual({ ok: false, brokenAtId: 3 });
});

test("a deleted first row breaks the chain at the new first row", () => {
  append(3);
  db.run("DELETE FROM audit_log WHERE id = 1");
  expect(verifyAuditChain(db)).toEqual({ ok: false, brokenAtId: 2 });
});

test("an edited row is detected", () => {
  append(3);
  db.exec("DROP TRIGGER audit_log_no_update");
  db.run(`UPDATE audit_log SET details = '{"x":1}' WHERE id = 1`);
  expect(verifyAuditChain(db)).toEqual({ ok: false, brokenAtId: 1 });
});

test("an edited column outside details is detected", () => {
  append(3);
  db.exec("DROP TRIGGER audit_log_no_update");
  db.run("UPDATE audit_log SET actor_user_id = 5 WHERE id = 2");
  expect(verifyAuditChain(db)).toEqual({ ok: false, brokenAtId: 2 });
});

test("every break is found, and entries after one are checked against what is there", () => {
  append(9);
  db.exec("DROP TRIGGER audit_log_no_update");
  db.run("DELETE FROM audit_log WHERE id IN (1, 4)");
  db.run("UPDATE audit_log SET at = at + 1 WHERE id IN (7, 9)");
  expect(checkAuditChain(db)).toEqual({ checked: 7, brokenIds: [2, 5, 7, 9] });
  append(2);
  expect(checkAuditChain(db)).toEqual({ checked: 9, brokenIds: [2, 5, 7, 9] });
});

test("listAudit pages in id order after afterId", () => {
  const rows = append(5);
  expect(listAudit(db, { limit: 2 }).map((r) => r.id)).toEqual([1, 2]);
  expect(listAudit(db, { afterId: 2, limit: 2 }).map((r) => r.id)).toEqual([3, 4]);
  expect(listAudit(db, { afterId: 4, limit: 2 })).toEqual([rows[4]!]);
});

test("pruning appends a checkpoint and the chain still verifies", () => {
  const old = append(3);
  clock.advance(800 * DAY);
  append(1);
  expect(pruneAudit(db, clock, clock.now() - 730 * DAY)).toBe(3);
  const rows = listAudit(db, { limit: 10 });
  expect(rows).toHaveLength(2);
  const last = rows[1]!;
  expect(last.action).toBe("audit.checkpoint");
  expect(last.actor_kind).toBe("system");
  expect(last.details).toEqual({ last_removed_hash: old[2]!.hash, removed_count: 3 });
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 2 });
});

test("pruning everything leaves a verifiable checkpoint, and a second pruning chains on", () => {
  append(2);
  clock.advance(800 * DAY);
  expect(pruneAudit(db, clock, clock.now())).toBe(2);
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 1 });
  append(1);
  clock.advance(800 * DAY);
  append(1);
  expect(pruneAudit(db, clock, clock.now() - 730 * DAY)).toBe(2);
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 2 });
});

test("pruning with nothing to remove writes nothing", () => {
  append(2);
  expect(pruneAudit(db, clock, clock.now() - DAY)).toBe(0);
  expect(listAudit(db, { limit: 10 })).toHaveLength(2);
});

test("pruning removes only the leading run of old rows, so a clock step back cannot cut the chain", () => {
  append(1);
  clock.advance(800 * DAY);
  append(1);
  // The system clock stepped back: a later row carries an older time.
  const back = new FakeClock(clock.now() - 800 * DAY);
  appendAudit(db, back, { actor: { kind: "system" }, action: "setting.changed" });
  expect(pruneAudit(db, clock, clock.now() - 730 * DAY)).toBe(1);
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 3 });
});

test("a removed checkpoint row breaks the chain", () => {
  append(2);
  clock.advance(800 * DAY);
  append(1);
  pruneAudit(db, clock, clock.now() - 730 * DAY);
  append(1);
  db.run("DELETE FROM audit_log WHERE action = 'audit.checkpoint'");
  expect(verifyAuditChain(db)).toEqual({ ok: false, brokenAtId: 3 });
});

test("the hash covers every field in the documented order (known answer)", () => {
  const row = appendAudit(db, clock, {
    actor: { kind: "user", userId: 7, deviceId: 3 },
    action: "user.updated",
    targetKind: "user",
    targetId: "9",
    details: { z: 1, a: "x" },
  });
  expect(GENESIS_HASH).toBe("0".repeat(64));
  const input = JSON.stringify([clock.now(), "user", 7, 3, "user.updated", "user", "9", { a: "x", z: 1 }, "0".repeat(64)]);
  expect(row.hash).toBe(createHash("sha256").update(input).digest("hex"));
});

test("two prunes on different days leave two checkpoints and the chain verifies", () => {
  append(2);
  clock.advance(800 * DAY);
  append(1); // row 3, kept by the first prune
  clock.advance(DAY);
  expect(pruneAudit(db, clock, clock.now() - 730 * DAY)).toBe(2); // checkpoint row 4
  clock.advance(DAY);
  append(1);
  // Cutoff between row 3 and the first checkpoint: removes row 3 only.
  expect(pruneAudit(db, clock, clock.now() - DAY - 1)).toBe(1);
  const rows = listAudit(db, { limit: 10 });
  expect(rows.filter((r) => r.action === "audit.checkpoint")).toHaveLength(2);
  expect(rows[0]!.action).toBe("audit.checkpoint");
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 3 });
});

// Plants a row with the given details text through DELETE + INSERT, which the UPDATE trigger does not block.
function plant(id: number, details: string) {
  const r = db.get<Record<string, string | number | null>>("SELECT * FROM audit_log WHERE id = ?", id)!;
  db.run("DELETE FROM audit_log WHERE id = ?", id);
  db.run(
    `INSERT INTO audit_log (id, at, actor_kind, actor_user_id, actor_device_id, action, target_kind, target_id, details, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, r.at!, r.actor_kind!, r.actor_user_id ?? null, r.actor_device_id ?? null, r.action!, r.target_kind ?? null, r.target_id ?? null, details, r.prev_hash!, r.hash!,
  );
}

for (const bad of ["not json", "null", "[1]", "3", '{"user_id":{"a":1}}', '{"user_id":[7]}']) {
  test(`a row with details ${JSON.stringify(bad)} is reported, not thrown, by verify and list`, () => {
    append(3);
    plant(2, bad);
    expect(verifyAuditChain(db)).toEqual({ ok: false, brokenAtId: 2 });
    const rows = listAudit(db, { limit: 10 });
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(rows[1]!.details).toEqual({});
  });
}

test("a checkpoint row with planted null details is reported, not thrown", () => {
  append(2);
  clock.advance(800 * DAY);
  append(1);
  pruneAudit(db, clock, clock.now() - 730 * DAY);
  const cp = listAudit(db, { limit: 10 }).find((r) => r.action === "audit.checkpoint")!;
  plant(cp.id, "null");
  expect(verifyAuditChain(db).ok).toBe(false);
});

test("a non-finite cutoff throws and removes nothing", () => {
  append(3);
  for (const cutoff of [NaN, Infinity, -Infinity]) expect(() => pruneAudit(db, clock, cutoff)).toThrow();
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 3 });
});

test("pruning is atomic: a failed checkpoint write removes nothing", () => {
  append(2);
  clock.advance(800 * DAY);
  append(1);
  db.exec("CREATE TRIGGER audit_fail BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'audit down'); END");
  expect(() => pruneAudit(db, clock, clock.now() - 730 * DAY)).toThrow("audit down");
  db.exec("DROP TRIGGER audit_fail");
  expect(listAudit(db, { limit: 10 })).toHaveLength(3);
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 3 });
});

const ids = (o: Omit<Parameters<typeof listAudit>[1], "limit"> & { limit?: number }) => listAudit(db, { limit: 10, ...o }).map((r) => r.id);

test("listAudit pages newest first with beforeId", () => {
  append(5);
  expect(ids({ order: "desc", limit: 2 })).toEqual([5, 4]);
  expect(ids({ order: "desc", beforeId: 4, limit: 2 })).toEqual([3, 2]);
  expect(ids({ order: "desc", beforeId: 2, limit: 2 })).toEqual([1]);
  expect(ids({ order: "desc", beforeId: 1 })).toEqual([]);
});

test("an action filter matches an exact action or a group ending in a dot", () => {
  for (const action of ["user.created", "require_code.changed", "user.disabled", "user.created"] as const) appendAudit(db, clock, { actor: { kind: "system" }, action });
  expect(ids({ action: "user." })).toEqual([1, 3, 4]);
  expect(ids({ action: "require_code." })).toEqual([2]);
  expect(ids({ action: "user.created" })).toEqual([1, 4]);
  expect(ids({ action: "user.creat" })).toEqual([]);
  expect(ids({ action: "user.", order: "desc", beforeId: 4, limit: 1 })).toEqual([3]);
});

/** Entries 1 to 5 concern account 7, and the rest do not, although they hold a 7. */
function people() {
  const other = { kind: "user", userId: 1, deviceId: null } as const;
  appendAudit(db, clock, { actor: { kind: "user", userId: 7, deviceId: 3 }, action: "device.enrolled", targetKind: "device", targetId: "3" });
  appendAudit(db, clock, { actor: other, action: "user.updated", targetKind: "user", targetId: "7" });
  appendAudit(db, clock, { actor: other, action: "device.removed", targetKind: "device", targetId: "3", details: { user_id: 7 } });
  appendAudit(db, clock, { actor: other, action: "booking.cancelled", targetKind: "booking", targetId: "9", details: { owner_user_id: 7 } });
  appendAudit(db, clock, { actor: other, action: "turn.ended", targetKind: "turn", targetId: "9", details: { holder_user_id: 7 } });
  appendAudit(db, clock, { actor: other, action: "device.removed", targetKind: "device", targetId: "7", details: { user_id: 1 } });
  appendAudit(db, clock, { actor: { kind: "user", userId: 1, deviceId: 7 }, action: "user.updated", targetKind: "user", targetId: "77", details: { devices_removed: 7 } });
}

test("a person filter finds the person as actor, as target, and in user_id, owner_user_id and holder_user_id details", () => {
  people();
  expect(ids({ userId: 7 })).toEqual([1, 2, 3, 4, 5]);
  expect(ids({ userId: 7, action: "device.", order: "desc" })).toEqual([3, 1]);
  expect(ids({ userId: 8 })).toEqual([]);
});

test("a person filter skips a planted row whose details are not JSON", () => {
  people();
  plant(3, "not json");
  plant(4, "[7]");
  expect(ids({ userId: 7 })).toEqual([1, 2, 5]);
  // Its actor and target still count.
  plant(2, "{");
  expect(ids({ userId: 7 })).toEqual([1, 2, 5]);
});
