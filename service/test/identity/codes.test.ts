import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ServiceContext } from "../../src/context";
import { CODE_TTL_MS, consumeCode, issueCode } from "../../src/identity/codes";
import { hashToken, normalizeOneTimeCode } from "../../src/identity/tokens";
import { disableUser, type UserRow } from "../../src/identity/users";
import { ApiError } from "../../src/errors";
import { listAudit, verifyAuditChain } from "../../src/records/audit";
import type { FakeClock } from "../support/fake-clock";
import { createTestContext, seedUser } from "../support/harness";
import { cleanupTestDbs } from "../support/test-db";

let ctx: ServiceContext;
let clock: FakeClock;
let user: UserRow;
const setup = { kind: "setup" } as const;

beforeEach(() => {
  ({ ctx, clock } = createTestContext());
  user = seedUser(ctx);
});
afterEach(cleanupTestDbs);

const norm = (code: string) => normalizeOneTimeCode(code)!;

test("a code works once", () => {
  const { code } = issueCode(ctx, user.id, { kind: "self", userId: user.id }, { kind: "user", userId: user.id, deviceId: null });
  expect(consumeCode(ctx, user.id, norm(code))).toBe(true);
  expect(consumeCode(ctx, user.id, norm(code))).toBe(false);
});

test("a code expires after exactly 10 minutes", () => {
  expect(CODE_TTL_MS).toBe(600_000);
  const a = issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  expect(a.expiresAt).toBe(clock.now() + CODE_TTL_MS);
  clock.advance(599_999);
  expect(consumeCode(ctx, user.id, norm(a.code))).toBe(true);
  const b = issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  clock.advance(600_000);
  expect(consumeCode(ctx, user.id, norm(b.code))).toBe(false);
});

test("a code for one account does not work for another", () => {
  const other = seedUser(ctx, { studentId: "0000001" });
  const { code } = issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  expect(consumeCode(ctx, other.id, norm(code))).toBe(false);
  // The failed attempt did not spend it.
  expect(consumeCode(ctx, user.id, norm(code))).toBe(true);
});

test("a wrong code is refused and leaves the right one usable", () => {
  const { code } = issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  const wrong = norm(code) === "00000000" ? "11111111" : "00000000";
  expect(consumeCode(ctx, user.id, wrong)).toBe(false);
  expect(consumeCode(ctx, user.id, norm(code))).toBe(true);
});

test("only the hash is stored", () => {
  const { code } = issueCode(ctx, user.id, { kind: "admin", userId: 99 }, { kind: "user", userId: 99, deviceId: 3 });
  const row = ctx.db.get<Record<string, unknown>>("SELECT * FROM enrollment_codes")!;
  expect(row).toEqual({
    id: 1,
    user_id: user.id,
    code_hash: hashToken(norm(code)),
    issued_at: clock.now(),
    expires_at: clock.now() + CODE_TTL_MS,
    used_at: null,
    issued_by_kind: "admin",
    issued_by_user_id: 99,
  });
  ctx.db.checkpoint();
  const bytes = readFileSync(`${ctx.config.data_dir}/test.db`);
  expect(bytes.includes(Buffer.from(norm(code)))).toBe(false);
  expect(bytes.includes(Buffer.from(code))).toBe(false);
});

test("issuing audits code.issued, or setup.code_issued from setup, without the code", () => {
  const self = issueCode(ctx, user.id, { kind: "self", userId: user.id }, { kind: "user", userId: user.id, deviceId: 5 });
  const fromSetup = issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  const audit = listAudit(ctx.db, { limit: 10 }).filter((e) => e.action !== "user.created");
  expect(audit.map((e) => [e.action, e.actor_kind, e.actor_device_id, e.target_kind, e.target_id, e.details])).toEqual([
    ["code.issued", "user", 5, "user", String(user.id), { issued_by_kind: "self" }],
    ["setup.code_issued", "setup", null, "user", String(user.id), { issued_by_kind: "setup" }],
  ]);
  const text = JSON.stringify(listAudit(ctx.db, { limit: 10 }));
  for (const c of [self.code, fromSetup.code]) expect(text).not.toContain(norm(c));
  expect(verifyAuditChain(ctx.db).ok).toBe(true);
});

test("no code is issued for a missing or disabled account", () => {
  const other = seedUser(ctx, { studentId: "0000001" });
  disableUser(ctx, other.id, setup);
  for (const id of [other.id, 999]) {
    let err: unknown;
    try {
      issueCode(ctx, id, { kind: "setup", userId: null }, setup);
    } catch (e) {
      err = e;
    }
    expect((err as ApiError).code).toBe("not_found");
  }
  expect(ctx.db.all("SELECT * FROM enrollment_codes")).toEqual([]);
});

test("code ids are never reused", () => {
  const lastId = () => ctx.db.get<{ id: number }>("SELECT MAX(id) AS id FROM enrollment_codes")!.id;
  issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  expect(lastId()).toBe(2);
  ctx.db.run("DELETE FROM enrollment_codes WHERE id = 2");
  issueCode(ctx, user.id, { kind: "setup", userId: null }, setup);
  expect(lastId()).toBe(3);
});
