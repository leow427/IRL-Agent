import { afterEach, beforeEach, expect, test } from "bun:test";
import { BROWSER_SESSION_TTL_MS, browserUser, countBrowsers, issueBrowserCode, signInBrowser, signOutBrowser, signOutBrowsers } from "../../src/identity/browsers";
import { CODE_TTL_MS } from "../../src/identity/codes";
import { DEVICE_IDLE_EXPIRY_MS, removeDevice } from "../../src/identity/devices";
import { disableUser, updateUser } from "../../src/identity/users";
import { listAudit } from "../../src/records/audit";
import { runRetention } from "../../src/records/retention";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

const SETUP = { kind: "setup" } as const;
let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext({ booking_site_url: "https://book.example.org" });
});
afterEach(() => t.cleanup());

const person = (displayName = "Person A", studentId = "0000001") => {
  const user = seedUser(t.ctx, { displayName, studentId });
  return { user, ...seedDevice(t.ctx, user.id) };
};
const signIn = (deviceId: number) => signInBrowser(t.ctx, issueBrowserCode(t.ctx, deviceId).code)!;

test("a code signs in one browser, once, and only its hash is stored", () => {
  const a = person();
  const { code } = issueBrowserCode(t.ctx, a.device.id);
  // As a person types it on a phone.
  const session = signInBrowser(t.ctx, ` ${code.toLowerCase().replace("-", " ")} `)!;
  expect(browserUser(t.ctx, session)?.id).toBe(a.user.id);
  expect(signInBrowser(t.ctx, code)).toBeNull();
  const stored = JSON.stringify([t.ctx.db.all("SELECT * FROM browser_sessions"), listAudit(t.ctx.db, { limit: 50 })]);
  expect(stored).not.toContain(session);
  expect(stored).not.toContain(code);
  expect(listAudit(t.ctx.db, { limit: 50 }).at(-1)).toMatchObject({ action: "browser.signed_in", actor_user_id: a.user.id, actor_device_id: a.device.id });
});

test("a code stops working at its end, and a new one replaces it", () => {
  const a = person();
  const old = issueBrowserCode(t.ctx, a.device.id).code;
  const next = issueBrowserCode(t.ctx, a.device.id).code;
  expect(signInBrowser(t.ctx, old)).toBeNull();
  t.clock.advance(CODE_TTL_MS);
  expect(signInBrowser(t.ctx, next)).toBeNull();
  for (const bad of ["", "XXXX", "x".repeat(40), "' OR 1=1 --"]) expect(signInBrowser(t.ctx, bad)).toBeNull();
});

test("a session ends 30 days after its last use", () => {
  const session = signIn(person().device.id);
  t.clock.advance(BROWSER_SESSION_TTL_MS - 1);
  expect(browserUser(t.ctx, session)).not.toBeNull();
  t.clock.advance(BROWSER_SESSION_TTL_MS - 1);
  expect(runRetention(t.ctx).browserSessions).toBe(0);
  t.clock.advance(1);
  expect(browserUser(t.ctx, session)).toBeNull();
  expect(runRetention(t.ctx).browserSessions).toBe(1);
});

test("a browser goes with its laptop, with a disabled account and with a change to admin", () => {
  const [a, b, c] = [person(), person("Person B", "0000002"), person("Person C", "0000003")];
  const sessions = [a, b, c].map((p) => signIn(p.device.id));
  removeDevice(t.ctx, a.device.id, SETUP);
  disableUser(t.ctx, b.user.id, SETUP);
  updateUser(t.ctx, c.user.id, { role: "admin" }, SETUP);
  expect(sessions.map((s) => browserUser(t.ctx, s))).toEqual([null, null, null]);
  expect(t.ctx.db.all("SELECT * FROM browser_sessions")).toEqual([]);
});

test("a browser ends with the time limit of its laptop, and a full disk does not stop it from reading", () => {
  const a = person();
  const session = signIn(a.device.id);
  t.clock.advance(BROWSER_SESSION_TTL_MS / 2);
  t.ctx.db.exec("CREATE TRIGGER full BEFORE UPDATE ON browser_sessions BEGIN SELECT RAISE(ABORT, 'full'); END");
  for (let i = 0; i < 2; i++) expect(browserUser(t.ctx, session)?.id).toBe(a.user.id);
  expect(t.logLines.filter((l) => l.includes("browsers.last_used_not_recorded"))).toHaveLength(1);
  t.ctx.db.exec("DROP TRIGGER full");
  t.ctx.db.run("UPDATE devices SET last_used_at = ? WHERE id = ?", t.clock.now() - DEVICE_IDLE_EXPIRY_MS, a.device.id);
  expect(browserUser(t.ctx, session)).toBeNull();
});

test("signing out ends one browser, or all of the account's and none of another's", () => {
  const [a, b] = [person(), person("Person B", "0000002")];
  const second = seedDevice(t.ctx, a.user.id);
  const [s1, s2, s3, other] = [signIn(a.device.id), signIn(a.device.id), signIn(second.device.id), signIn(b.device.id)];
  signOutBrowser(t.ctx, s1);
  expect(browserUser(t.ctx, s1)).toBeNull();
  expect(countBrowsers(t.ctx, a.user.id)).toBe(2);
  const unused = issueBrowserCode(t.ctx, second.device.id).code;
  expect(signOutBrowsers(t.ctx, a.device)).toBe(2);
  expect([s2, s3].map((s) => browserUser(t.ctx, s))).toEqual([null, null]);
  expect(signInBrowser(t.ctx, unused)).toBeNull();
  expect(browserUser(t.ctx, other)?.id).toBe(b.user.id);
});

test("the client's calls: the address, a code, signing out, and the refusals", async () => {
  const a = person();
  const get = async (key: string) => (await call(t.app, "GET", "/api/client/browsers", { key })).json();
  expect(await get(a.key)).toEqual({ url: "https://book.example.org", signed_in: 0 });
  const { code } = (await (await call(t.app, "POST", "/api/client/browsers/code", { key: a.key })).json()) as { code: string };
  expect(signInBrowser(t.ctx, code)).not.toBeNull();
  expect(await get(a.key)).toMatchObject({ signed_in: 1 });
  // The records name what the service holds.
  expect(await (await call(t.app, "GET", "/api/client/usage", { key: a.key })).json()).toMatchObject({ browsers: 1 });
  expect(await (await call(t.app, "DELETE", "/api/client/browsers", { key: a.key })).json()).toEqual({ signed_out: 1 });
  // A second laptop without a code is limited on its first day (section 5.6).
  const limited = await call(t.app, "POST", "/api/client/browsers/code", { key: seedDevice(t.ctx, a.user.id).key });
  expect([limited.status, ((await limited.json()) as any).error.code]).toEqual([403, "restricted_device"]);
  expect((await call(t.app, "POST", "/api/client/browsers/code")).status).toBe(401);
  delete t.ctx.config.booking_site_url;
  expect(await get(a.key)).toEqual({ url: null, signed_in: 0 });
  expect((await call(t.app, "POST", "/api/client/browsers/code", { key: a.key })).status).toBe(404);
});
