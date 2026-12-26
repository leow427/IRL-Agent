import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EnrollResponse, ErrorBody } from "@irl/shared";
import { issueCode } from "../../src/identity/codes";
import { authenticateDeviceKey, pendingDeviceNotices } from "../../src/identity/devices";
import { createEnrollmentLimiter } from "../../src/identity/enrollment";
import { disableUser } from "../../src/identity/users";
import { listAudit } from "../../src/records/audit";
import { countSecurityEvents, listSecurityEvents } from "../../src/records/security-events";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";
import { cleanupTestDbs } from "../support/test-db";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(cleanupTestDbs);

const WINDOW_MS = 15 * 60_000;
const FAILED = "Enrollment failed. Check the student ID, and enter a one-time code if your account requires one.";
const LIMITED = "Too many enrollment attempts. Try again later.";
const FAILURE_TYPES = ["enroll_no_match", "enroll_bad_code", "enroll_code_missing"] as const;

const enroll = (body: Record<string, unknown>) =>
  call(t.app, "POST", "/api/device/enroll", { body: { device_name: "laptop", platform: "macos", ...body } });

const limitedRows = (scope: "id" | "service") =>
  listSecurityEvents(t.ctx.db, { limit: 1000 }).filter((e) => e.type === "enroll_rate_limited" && e.details.scope === scope);

const codeFor = (userId: number) => issueCode(t.ctx, userId, { kind: "setup", userId: null }, { kind: "setup" }).code;

async function expectFailed(res: Response): Promise<string> {
  expect(res.status).toBe(401);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ error: { code: "enrollment_failed", message: FAILED } });
  return text;
}

test("a matching active staff account without the code setting receives a key", async () => {
  const user = seedUser(t.ctx, { studentId: "0000000" });
  const res = await enroll({ student_id: " 0000000 ", device_name: "  laptop  " });
  expect(res.status).toBe(201);
  const body = EnrollResponse.parse(await res.json());
  expect(body.device_key.startsWith("irld_")).toBe(true);
  expect(body.device).toEqual({
    id: body.device.id,
    name: "laptop",
    platform: "macos",
    enrolled_at: new Date(t.clock.now()).toISOString(),
    last_used_at: new Date(t.clock.now()).toISOString(),
    limited_until: null,
  });
  expect(body.user).toEqual({ id: user.id, display_name: "Test Person", role: "staff", require_code: { enabled: false, enforced_by_role: false } });
  expect(authenticateDeviceKey(t.ctx, body.device_key)?.device.id).toBe(body.device.id);
  const entry = listAudit(t.ctx.db, { limit: 10 }).find((e) => e.action === "device.enrolled")!;
  expect(entry).toMatchObject({
    actor_kind: "user",
    actor_user_id: user.id,
    actor_device_id: body.device.id,
    target_kind: "device",
    target_id: String(body.device.id),
  });
  expect(entry.details).toEqual({ device_id: body.device.id, platform: "macos", with_code: false });
});

test("unknown ID, disabled account, wrong code and missing code return byte-identical bodies", async () => {
  const bodies: string[] = [];
  bodies.push(await expectFailed(await enroll({ student_id: "0000001" })));
  bodies.push(await expectFailed(await enroll({ student_id: "not-an-id" })));
  const staff = seedUser(t.ctx, { studentId: "0000000" });
  bodies.push(await expectFailed(await enroll({ student_id: "0000000", code: "AAAA-AAAA" })));
  bodies.push(await expectFailed(await enroll({ student_id: "0000000", code: "!!" })));
  disableUser(t.ctx, staff.id, { kind: "setup" });
  bodies.push(await expectFailed(await enroll({ student_id: "0000000" })));
  // The ID is free again after the disable, so the same example ID can serve as an admin.
  seedUser(t.ctx, { studentId: "0000000", role: "admin" });
  bodies.push(await expectFailed(await enroll({ student_id: "0000000" })));
  seedUser(t.ctx, { studentId: "0000001", requireCode: true });
  bodies.push(await expectFailed(await enroll({ student_id: "0000001" })));
  expect(new Set(bodies).size).toBe(1);
});

test("an admin account with a valid code receives a full-rights key and the code is spent", async () => {
  const admin = seedUser(t.ctx, { role: "admin" });
  seedDevice(t.ctx, admin.id, { withCode: true });
  const code = codeFor(admin.id);
  const res = await enroll({ student_id: "0000000", code: code.toLowerCase().replace("-", " ") });
  expect(res.status).toBe(201);
  const body = EnrollResponse.parse(await res.json());
  expect(body.user.role).toBe("admin");
  expect(body.user.require_code).toEqual({ enabled: false, enforced_by_role: true });
  expect(body.device.limited_until).toBeNull();
  const auth = authenticateDeviceKey(t.ctx, body.device_key)!;
  expect(auth.device.enrolled_with_code).toBe(true);
  expect(listAudit(t.ctx.db, { limit: 20 }).find((e) => e.action === "device.enrolled")!.details.with_code).toBe(true);
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM enrollment_codes WHERE used_at IS NULL")!.n).toBe(0);
  await expectFailed(await enroll({ student_id: "0000000", code }));
});

test("a valid code on an account with the setting off and another device gives full rights", async () => {
  const user = seedUser(t.ctx);
  seedDevice(t.ctx, user.id);
  const body = EnrollResponse.parse(await (await enroll({ student_id: "0000000", code: codeFor(user.id) })).json());
  expect(body.device.limited_until).toBeNull();
  expect(authenticateDeviceKey(t.ctx, body.device_key)!.device.enrolled_with_code).toBe(true);
});

test("a staff device enrolled without a code is not marked as enrolled with one", async () => {
  seedUser(t.ctx);
  const body = EnrollResponse.parse(await (await enroll({ student_id: "0000000" })).json());
  expect(authenticateDeviceKey(t.ctx, body.device_key)!.device.enrolled_with_code).toBe(false);
});

test("a supplied code must be valid even when the account does not require one", async () => {
  const user = seedUser(t.ctx);
  await expectFailed(await enroll({ student_id: "0000000", code: "AAAA-AAAA" }));
  const events = listSecurityEvents(t.ctx.db, { limit: 10 });
  expect(events.map((e) => [e.type, e.user_id])).toEqual([["enroll_bad_code", user.id]]);
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM devices")!.n).toBe(0);
});

test("each failure is recorded as a committed security event with its type", async () => {
  const admin = seedUser(t.ctx, { role: "admin" });
  await enroll({ student_id: "0000001" });
  await enroll({ student_id: "0000000" });
  await enroll({ student_id: "0000000", code: "AAAA-AAAA" });
  const events = listSecurityEvents(t.ctx.db, { limit: 10 }).reverse();
  expect(events.map((e) => [e.type, e.user_id])).toEqual([
    ["enroll_no_match", null],
    ["enroll_code_missing", admin.id],
    ["enroll_bad_code", admin.id],
  ]);
  expect(countSecurityEvents(t.ctx.db, { types: [...FAILURE_TYPES], since: 0 }).count).toBe(3);
});

test("five failures for one ID rate-limit that ID and not another", async () => {
  const user = seedUser(t.ctx);
  seedUser(t.ctx, { studentId: "0000001" });
  for (let i = 0; i < 5; i++) await expectFailed(await enroll({ student_id: "0000000", code: "AAAA-AAAA" }));
  const code = codeFor(user.id);
  const limited = await enroll({ student_id: "0000000", code });
  expect(limited.status).toBe(429);
  const body = ErrorBody.parse(await limited.json());
  expect(body.error.code).toBe("enrollment_rate_limited");
  expect(body.error.message).toBe(LIMITED);
  const retry = body.error.details!.retry_after_seconds as number;
  expect(retry).toBe(15 * 60);
  expect(limited.headers.get("retry-after")).toBe(String(retry));
  // A refused attempt spends no code and enrolls nothing.
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM enrollment_codes WHERE used_at IS NULL")!.n).toBe(1);
  expect(listSecurityEvents(t.ctx.db, { limit: 1 })[0]).toMatchObject({ type: "enroll_rate_limited", user_id: null });

  expect((await enroll({ student_id: "0000001" })).status).toBe(201);
  t.clock.advance(WINDOW_MS - 1000);
  const later = await enroll({ student_id: "0000000" });
  expect(later.status).toBe(429);
  expect(ErrorBody.parse(await later.json()).error.details).toEqual({ retry_after_seconds: 1 });
  t.clock.advance(1000);
  expect((await enroll({ student_id: "0000000" })).status).toBe(201);
});

test("a known and an unknown ID reach the limit at the same attempt", async () => {
  seedUser(t.ctx, { role: "admin" });
  const run = async (studentId: string) => {
    const out: Array<[number, string]> = [];
    for (let i = 0; i < 6; i++) {
      const res = await enroll({ student_id: studentId });
      out.push([res.status, await res.text()]);
    }
    return out;
  };
  const known = await run("0000000");
  const unknown = await run("0000001");
  expect(known.map(([s]) => s)).toEqual([401, 401, 401, 401, 401, 429]);
  expect(unknown).toEqual(known);
});

test("the per-ID limit counts the ID after normalization", async () => {
  seedUser(t.ctx);
  for (let i = 0; i < 5; i++) await enroll({ student_id: i % 2 ? " 0000000" : "0000000 ", code: "AAAA-AAAA" });
  expect((await enroll({ student_id: "0000000" })).status).toBe(429);
});

test("50 failures across the service pause every new enrollment until the window passes", async () => {
  seedUser(t.ctx);
  // Distinct malformed IDs stay under the per-ID limit and need no account.
  for (let i = 0; i < 50; i++) {
    await expectFailed(await enroll({ student_id: `x${i}` }));
    t.clock.advance(1000);
  }
  t.clock.advance(1234);
  // The failures were committed, which is what the service-wide limit reads.
  expect(countSecurityEvents(t.ctx.db, { types: [...FAILURE_TYPES], since: 0 }).count).toBe(50);
  const paused = await enroll({ student_id: "0000000" });
  expect(paused.status).toBe(429);
  // The oldest failure is 51.234 s old, so it leaves the 900 s window in 848.766 s.
  expect(ErrorBody.parse(await paused.json()).error.details).toEqual({ retry_after_seconds: 849 });
  expect(listSecurityEvents(t.ctx.db, { limit: 1 })[0]).toMatchObject({ type: "enroll_rate_limited", user_id: null });
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM devices")!.n).toBe(0);
  t.clock.advance(WINDOW_MS);
  expect((await enroll({ student_id: "0000000" })).status).toBe(201);
});

test("successful enrollments count toward the per-ID limit", async () => {
  seedUser(t.ctx);
  for (let i = 0; i < 5; i++) expect((await enroll({ student_id: "0000000" })).status).toBe(201);
  expect((await enroll({ student_id: "0000000" })).status).toBe(429);
});

test("successful enrollments count toward the service-wide limit", async () => {
  seedUser(t.ctx);
  seedUser(t.ctx, { studentId: "0000001" });
  for (let i = 0; i < 5; i++) expect((await enroll({ student_id: "0000000" })).status).toBe(201);
  for (let i = 0; i < 45; i++) await expectFailed(await enroll({ student_id: `x${i}` }));
  expect((await enroll({ student_id: "0000001" })).status).toBe(429);
});

test("refused attempts write one security event per lockout, not one per attempt", async () => {
  const limitedRows = () => listSecurityEvents(t.ctx.db, { limit: 1000 }).reverse().filter((e) => e.type === "enroll_rate_limited").map((e) => e.details);
  seedUser(t.ctx);
  for (let i = 0; i < 5; i++) await enroll({ student_id: "0000001" });
  for (let i = 0; i < 30; i++) expect((await enroll({ student_id: "0000001" })).status).toBe(429);
  expect(limitedRows()).toEqual([{ scope: "id" }]);
  // A new lockout after the window is a new period, logged once more.
  t.clock.advance(WINDOW_MS);
  for (let i = 0; i < 5; i++) await enroll({ student_id: "0000001" });
  for (let i = 0; i < 30; i++) await enroll({ student_id: "0000001" });
  expect(limitedRows()).toEqual([{ scope: "id" }, { scope: "id" }]);
  for (let i = 0; i < 45; i++) await expectFailed(await enroll({ student_id: `x${i}` }));
  for (let i = 0; i < 30; i++) expect((await enroll({ student_id: i % 2 ? "0000000" : `y${i}` })).status).toBe(429);
  expect(limitedRows()).toEqual([{ scope: "id" }, { scope: "id" }, { scope: "service" }]);
});

test("refused attempts do not count toward the per-ID limit", async () => {
  seedUser(t.ctx);
  for (let i = 0; i < 5; i++) await enroll({ student_id: "0000000", code: "AAAA-AAAA" });
  for (let m = 1; m <= 14; m++) {
    t.clock.advance(60_000);
    expect((await enroll({ student_id: "0000000" })).status).toBe(429);
  }
  expect(limitedRows("id")).toHaveLength(1);
  t.clock.advance(60_000);
  expect((await enroll({ student_id: "0000000" })).status).toBe(201);
});

test("refused attempts do not count toward the service-wide limit", async () => {
  seedUser(t.ctx);
  // 49 counted failures and one per-ID lockout row: the next attempt is the 50th and is allowed.
  for (let i = 0; i < 5; i++) await enroll({ student_id: "0000001" });
  expect((await enroll({ student_id: "0000001" })).status).toBe(429);
  for (let i = 0; i < 44; i++) await expectFailed(await enroll({ student_id: `x${i}` }));
  expect((await enroll({ student_id: "0000000" })).status).toBe(201);
  // Now at the limit: refused attempts spread across the window add nothing to it.
  for (let i = 0; i < 60; i++) {
    t.clock.advance(14_000);
    expect((await enroll({ student_id: `y${i}` })).status).toBe(429);
  }
  expect(limitedRows("id")).toHaveLength(1);
  expect(limitedRows("service")).toHaveLength(1);
  t.clock.advance(WINDOW_MS - 60 * 14_000);
  expect((await enroll({ student_id: "0000000" })).status).toBe(201);
});

test("the service-wide retry time counts from a success older than the failures", async () => {
  seedUser(t.ctx);
  expect((await enroll({ student_id: "0000000" })).status).toBe(201);
  t.clock.advance(1000);
  for (let i = 0; i < 49; i++) {
    await expectFailed(await enroll({ student_id: `x${i}` }));
    t.clock.advance(1000);
  }
  t.clock.advance(1234);
  const paused = await enroll({ student_id: "0000001" });
  expect(paused.status).toBe(429);
  expect(ErrorBody.parse(await paused.json()).error.details).toEqual({ retry_after_seconds: 849 });
});

test("the service-wide count survives a new limiter, as after a restart", async () => {
  seedUser(t.ctx);
  for (let i = 0; i < 50; i++) await enroll({ student_id: `x${i}` });
  t.ctx.enrollmentLimiter = createEnrollmentLimiter();
  expect((await enroll({ student_id: "0000000" })).status).toBe(429);
});

test("the rate-limit body is identical for account and service limits", async () => {
  for (let i = 0; i < 5; i++) await enroll({ student_id: "0000001" });
  const perId = ErrorBody.parse(await (await enroll({ student_id: "0000001" })).json());
  for (let i = 0; i < 45; i++) await enroll({ student_id: `x${i}` });
  const service = ErrorBody.parse(await (await enroll({ student_id: "0000000" })).json());
  for (const b of [perId, service]) {
    expect(b.error.code).toBe("enrollment_rate_limited");
    expect(b.error.message).toBe(LIMITED);
    expect(Object.keys(b.error)).toEqual(["code", "message", "details"]);
    expect(Object.keys(b.error.details!)).toEqual(["retry_after_seconds"]);
  }
});

test("the student ID never appears in logs, the database file, audit details or security events", async () => {
  seedUser(t.ctx, { studentId: "0000001" });
  expect((await enroll({ student_id: "0000001" })).status).toBe(201);
  await enroll({ student_id: "0000001", code: "AAAA-AAAA" });
  t.clock.advance(WINDOW_MS);
  for (let i = 0; i < 5; i++) await enroll({ student_id: "0000001", code: "AAAA-AAAA" });
  expect((await enroll({ student_id: "0000001" })).status).toBe(429);
  const needle = "0000001";
  expect(t.logLines.join("\n")).not.toContain(needle);
  expect(JSON.stringify(listAudit(t.ctx.db, { limit: 100 }))).not.toContain(needle);
  expect(JSON.stringify(listSecurityEvents(t.ctx.db, { limit: 100 }))).not.toContain(needle);
  t.ctx.db.checkpoint();
  for (const f of ["test.db", "test.db-wal"]) {
    const p = join(t.ctx.config.data_dir, f);
    if (existsSync(p)) expect(readFileSync(p).includes(Buffer.from(needle))).toBe(false);
  }
});

test("an existing device sees a notice for the new one, and a device enrolled without a code is limited", async () => {
  const user = seedUser(t.ctx);
  const { device: old } = seedDevice(t.ctx, user.id);
  t.clock.advance(1);
  const body = EnrollResponse.parse(await (await enroll({ student_id: "0000000", device_name: "new laptop" })).json());
  expect(pendingDeviceNotices(t.ctx.db, old).map((d) => d.id)).toEqual([body.device.id]);
  expect(body.device.limited_until).toBe(new Date(t.clock.now() + 86_400_000).toISOString());
});

test("a student ID in the query string is ignored and the body is required", async () => {
  seedUser(t.ctx);
  const bad = [
    await call(t.app, "POST", "/api/device/enroll?student_id=0000000"),
    await call(t.app, "POST", "/api/device/enroll?student_id=0000000", { body: { device_name: "laptop", platform: "macos" } }),
    await call(t.app, "POST", "/api/device/enroll", { rawBody: '{"student_id": "0000000",', headers: { "content-type": "application/json" } }),
    await enroll({ student_id: "0000000", device_name: "   " }),
    await enroll({ student_id: "0000000", code: "" }),
    await enroll({ student_id: "0".repeat(33) }),
  ];
  for (const res of bad) {
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(ErrorBody.parse(JSON.parse(text)).error.code).toBe("invalid_request");
    expect(text).not.toContain("0000000");
  }
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM devices")!.n).toBe(0);
  // A malformed body is not a failed attempt, so it counts toward no limit.
  expect(countSecurityEvents(t.ctx.db, { types: [...FAILURE_TYPES], since: 0 }).count).toBe(0);
});

test("a lockout whose event could not be written is noted at the next refused attempt", async () => {
  for (let i = 0; i < 5; i++) await expectFailed(await enroll({ student_id: "0000001" }));
  t.ctx.db.exec("CREATE TRIGGER full BEFORE INSERT ON security_events BEGIN SELECT RAISE(ABORT, 'full'); END");
  expect((await enroll({ student_id: "0000001" })).status).toBe(500);
  t.ctx.db.exec("DROP TRIGGER full");
  for (let i = 0; i < 2; i++) expect((await enroll({ student_id: "0000001" })).status).toBe(429);
  expect(limitedRows("id")).toHaveLength(1);
});
