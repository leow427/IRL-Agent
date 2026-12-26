import { afterEach, beforeEach, expect, test } from "bun:test";
import { BROWSER_SESSION_TTL_MS, browserUser, countBrowsers, issueBrowserCode, signInBrowser, signOutBrowser, signOutBrowsers } from "../../src/identity/browsers";
import { CODE_TTL_MS } from "../../src/identity/codes";
import { DEVICE_IDLE_EXPIRY_MS, removeDevice } from "../../src/identity/devices";
import { enroll } from "../../src/identity/enrollment";
import { disableUser, setRequireCode, updateUser } from "../../src/identity/users";
import { listAudit } from "../../src/records/audit";
import { runRetention } from "../../src/records/retention";
import { listSecurityEvents } from "../../src/records/security-events";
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
  // Nor does /browser count it.
  expect(countBrowsers(t.ctx, a.user.id)).toBe(0);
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

const WINDOW_MS = 15 * 60_000;
/** Attempts on the page with student IDs that nobody has, up to the limit of the page. */
const guessToLimit = () => {
  for (let i = 0; i < t.ctx.settings.get("enroll.service_max_failures"); i++) expect(signInBrowser(t.ctx, String(7_000_000 + i))).toBeNull();
};

test("a student ID signs in a browser of a person without a laptop, and is stored and logged nowhere", () => {
  // Eight digits can also be read as a code.
  const user = seedUser(t.ctx, { studentId: "12345678" });
  const session = signInBrowser(t.ctx, " 12345678 ")!;
  expect(browserUser(t.ctx, session)?.id).toBe(user.id);
  expect(countBrowsers(t.ctx, user.id)).toBe(1);
  expect(listAudit(t.ctx.db, { limit: 50 }).at(-1)).toMatchObject({ action: "browser.signed_in", actor_user_id: user.id, actor_device_id: null, target_id: String(user.id), details: { with_code: false } });
  expect(JSON.stringify([t.ctx.db.all("SELECT * FROM browser_sessions"), listAudit(t.ctx.db, { limit: 50 }), t.logLines])).not.toContain("12345678");
  // It opens the booking page only: the service's API wants a device key.
  return call(t.app, "GET", "/api/client/browsers", { key: session }).then((res) => expect(res.status).toBe(401));
});

test("a browser signed in with a student ID ends with its time, the account, a corrected student ID and /browser", () => {
  const people = [1, 2, 3, 4].map((n) => ({ id: `000000${n}`, user: seedUser(t.ctx, { displayName: `Person ${n}`, studentId: `000000${n}` }) }));
  const [idle, disabled, corrected, signedOut] = people as [(typeof people)[0], (typeof people)[0], (typeof people)[0], (typeof people)[0]];
  const sessions = people.map((p) => signInBrowser(t.ctx, p.id)!);
  const laptop = seedDevice(t.ctx, corrected.user.id);
  const byCode = signIn(laptop.device.id);
  disableUser(t.ctx, disabled.user.id, SETUP);
  updateUser(t.ctx, corrected.user.id, { studentId: "0000008" }, SETUP);
  expect(signOutBrowsers(t.ctx, seedDevice(t.ctx, signedOut.user.id).device)).toBe(1);
  expect(sessions.map((s) => browserUser(t.ctx, s)?.id ?? null)).toEqual([idle.user.id, null, null, null]);
  // The old number can be a colleague's, who signed in with it. A code came from the person's own laptop, which stays too.
  expect(browserUser(t.ctx, byCode)?.id).toBe(corrected.user.id);
  expect(t.ctx.db.all("SELECT user_id FROM browser_sessions ORDER BY user_id")).toEqual([{ user_id: idle.user.id }, { user_id: corrected.user.id }]);
  t.clock.advance(BROWSER_SESSION_TTL_MS);
  expect(browserUser(t.ctx, sessions[0]!)).toBeNull();
  expect(runRetention(t.ctx).browserSessions).toBe(2);
});

test("a person who wants codes for new devices needs one for a browser, and an admin does not", () => {
  const a = person();
  setRequireCode(t.ctx, a.user.id, true, SETUP);
  expect(signInBrowser(t.ctx, "0000001")).toBeNull();
  expect(browserUser(t.ctx, signIn(a.device.id))?.id).toBe(a.user.id);
  // Admins see whose student ID was tried.
  expect(listSecurityEvents(t.ctx.db, { limit: 5 })).toMatchObject([{ type: "browser_code_missing", user_id: a.user.id }]);
  const admin = seedUser(t.ctx, { studentId: "0000002", role: "admin" });
  expect(browserUser(t.ctx, signInBrowser(t.ctx, "0000002")!)?.id).toBe(admin.id);
});

test("a person who starts to want codes signs out the browsers that needed only the student ID", () => {
  const a = person();
  const [byId, byCode] = [signInBrowser(t.ctx, "0000001")!, signIn(a.device.id)];
  setRequireCode(t.ctx, a.user.id, false, SETUP);
  expect(browserUser(t.ctx, byId)?.id).toBe(a.user.id);
  setRequireCode(t.ctx, a.user.id, true, SETUP);
  expect(browserUser(t.ctx, byId)).toBeNull();
  expect(browserUser(t.ctx, byCode)?.id).toBe(a.user.id);
});

test("one student ID signs in a few browsers in a row and no more, on the page only", () => {
  const a = person();
  person("Person B", "0000002");
  const allowed = t.ctx.settings.get("enroll.id_max_failures");
  for (let i = 0; i < allowed; i++) expect(signInBrowser(t.ctx, "0000001")).not.toBeNull();
  expect(() => signInBrowser(t.ctx, "0000001")).toThrow("Too many sign-in attempts");
  expect(countBrowsers(t.ctx, a.user.id)).toBe(allowed);
  expect(signInBrowser(t.ctx, "0000002")).not.toBeNull();
  expect(enroll(t.ctx, { student_id: "0000001", device_name: "laptop", platform: "macos" }).user.id).toBe(a.user.id);
  t.clock.advance(WINDOW_MS);
  expect(signInBrowser(t.ctx, "0000001")).not.toBeNull();
});

test("guessing student IDs pauses the page's sign-ins with an ID, and neither codes nor laptops", () => {
  const a = person();
  guessToLimit();
  expect(() => signInBrowser(t.ctx, "0000001")).toThrow("Too many sign-in attempts");
  expect(browserUser(t.ctx, signIn(a.device.id))?.id).toBe(a.user.id);
  expect(enroll(t.ctx, { student_id: "0000001", device_name: "laptop", platform: "macos" }).user.id).toBe(a.user.id);
  // Refused attempts do not count, so the pause ends.
  t.clock.advance(WINDOW_MS);
  expect(signInBrowser(t.ctx, "0000001")).not.toBeNull();
  const events = listSecurityEvents(t.ctx.db, { limit: 1000 });
  expect(new Set(events.map((e) => e.type))).toEqual(new Set(["browser_no_match"]));
  expect(events).toHaveLength(t.ctx.settings.get("enroll.service_max_failures"));
  expect(JSON.stringify(events)).not.toContain("7000000");
});

test("laptop sign-ins that are paused do not pause the page, and people who sign in do not use up its limit", () => {
  const limit = t.ctx.settings.get("enroll.service_max_failures");
  for (let i = 0; i <= limit; i++) seedUser(t.ctx, { studentId: String(1_000_000 + i) });
  for (let i = 0; i < limit; i++) expect(() => enroll(t.ctx, { student_id: String(7_000_000 + i), device_name: "laptop", platform: "macos" })).toThrow();
  expect(() => enroll(t.ctx, { student_id: "1000000", device_name: "laptop", platform: "macos" })).toThrow("Too many enrollment attempts");
  for (let i = 0; i <= limit; i++) expect(signInBrowser(t.ctx, String(1_000_000 + i))).not.toBeNull();
});
