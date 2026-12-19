import { afterEach, expect, test } from "bun:test";
import { putProfile } from "../../../service/src/identity/profiles";
import { call } from "../../../service/test/support/harness";
import { flush, until } from "../../../service/test/support/wait";
import { PROFILE_CHANGED } from "../../src/view/profile";
import { CHAT, pluginService, pluginWindow, type PluginService } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const PREAMBLE = "The person's profile file. It tells you who you are working with.";
const adminEdit = (s: PluginService, body: string) => putProfile(s.t.ctx, s.b.user.id, body, "admin", { kind: "setup" });
/** The profile text the context hook added, or null. */
const profileIn = (system: string[]) => system.find((t) => t.startsWith(PREAMBLE))?.slice(PREAMBLE.length).trim() ?? null;

test("a changed profile is not sent until the person accepts it", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  // PA-82: a first profile is also asked about.
  adminEdit(s, "I work on the robot arm.");
  expect(profileIn(await w.context("ses_1"))).toBeNull();
  await w.request("ses_1");
  await until(() => w.asks("profile").length > 0);
  expect(w.asks("profile")).toEqual([{}]);
  const first = (await w.call("profile", {})).output;
  expect(first).toMatchObject({ accepted: null, current: { body: "I work on the robot arm.", updated_by: "admin" } });
  expect(await w.call("accept_profile", { digest: first.current.digest })).toEqual({ ok: true, output: {} });
  expect(profileIn(await w.context("ses_1"))).toBe("I work on the robot arm.");

  // An admin changes it: the next session still gets the accepted copy until the person accepts the new one.
  adminEdit(s, "I work on the robot arm and the conveyor.");
  expect(profileIn(await w.context("ses_2"))).toBe("I work on the robot arm.");
  await w.request("ses_2");
  await until(() => w.asks("profile").length > 1);
  const second = (await w.call("profile", {})).output;
  expect(second).toMatchObject({ accepted: { body: "I work on the robot arm." }, current: { body: "I work on the robot arm and the conveyor." } });
  // Asked once per change in a run.
  await w.context("ses_3");
  await w.request("ses_3");
  await Bun.sleep(5);
  expect(w.asks("profile")).toHaveLength(2);
  expect(await w.call("accept_profile", { digest: second.current.digest })).toEqual({ ok: true, output: {} });
  expect(profileIn(await w.context("ses_2"))).toBe("I work on the robot arm and the conveyor.");
  // A digest the client never saw is refused, and nothing is stored.
  expect(await w.call("accept_profile", { digest: "0".repeat(64) })).toMatchObject({ ok: false, code: "invalid_state" });
  expect((await s.storage.get("profile_accepted")) as unknown).toMatchObject({ body: "I work on the robot arm and the conveyor." });
});

test("a request that waits in the queue asks about the profile only once it is answered", async () => {
  const s = await pluginService(cleanups);
  const a = s.t.user("Person A");
  const w = await pluginWindow(s, cleanups);
  adminEdit(s, "I work on the robot arm.");
  expect((await call(s.t.app, "POST", CHAT, { key: a.key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } })).status).toBe(200);
  await w.context("ses_1");
  const held = async () => {
    while ((await w.snapshot()).hold === null) await flush();
  };
  // A request that is cancelled was not answered.
  const cancelled = w.request("ses_1").catch((e: Error) => e.message);
  await held();
  await w.call("cancel_hold", {});
  expect(await cancelled).toContain("400");
  await Bun.sleep(5);
  expect(w.asks("profile")).toEqual([]);
  const request = w.request("ses_1");
  await held();
  await flush();
  expect(w.asks("profile")).toEqual([]);
  await call(s.t.app, "POST", "/api/client/release", { key: a.key });
  await w.call("rejoin", {});
  await request;
  await until(() => w.asks("profile").length > 0);
  expect(w.asks("profile")).toHaveLength(1);
});

test("two changes before the question opens ask once, and a question put back still finds the change", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  adminEdit(s, "I work on the robot arm.");
  await w.context("ses_1");
  await w.request("ses_1");
  await until(() => w.asks("profile").length > 0);
  adminEdit(s, "I work on the conveyor.");
  // The TUI part reads the profile as the question's turn comes, and again when a card put the question back.
  for (let i = 0; i < 2; i++)
    expect(await w.call("profile", { asking: true })).toMatchObject({ ok: true, output: { accepted: null, current: { body: "I work on the conveyor." } } });
  // "Not now", then a new session.
  await w.context("ses_2");
  await w.request("ses_2");
  await Bun.sleep(5);
  expect(w.asks("profile")).toHaveLength(1);
});

test("an edit saved through this client is accepted at once", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const shown = await w.call("profile", {});
  expect(shown).toMatchObject({ ok: true, output: { accepted: null, current: { body: "" } } });
  const saved = await w.call("save_profile", { body: "Mine.", base_digest: shown.output.current.digest });
  expect(saved).toMatchObject({ ok: true, output: { body: "Mine.", updated_by: "self", updated_by_device: s.b.device.name } });
  expect(profileIn(await w.context("ses_1"))).toBe("Mine.");
  await w.request("ses_1");
  await Bun.sleep(5);
  expect(w.asks("profile")).toEqual([]);
  expect(await w.call("profile", {})).toMatchObject({ ok: true, output: { accepted: { body: "Mine." }, current: { body: "Mine." } } });

  // A save from a stale copy is refused with the client's own words, and the accepted copy is kept.
  expect(await w.call("save_profile", { body: "Stale.", base_digest: shown.output.current.digest })).toEqual({
    ok: false,
    code: "invalid_state",
    message: PROFILE_CHANGED,
    details: { reason: "profile_changed" },
  });
  expect(profileIn(await w.context("ses_2"))).toBe("Mine.");
});

test("a device under first-day limits sees the service's own message", async () => {
  const s = await pluginService(cleanups);
  const second = s.t.secondDevice(s.b.user.id);
  await s.storage.set("device", second.key);
  const w = await pluginWindow(s, cleanups);
  const result = await w.call("save_profile", { body: "From the new laptop." });
  expect(result).toEqual({ ok: false, code: "restricted_device", message: "This device has limited rights for its first 24 hours." });
});

test("the service is unreachable at session start: the accepted copy is used", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  await w.call("save_profile", { body: "Mine." });
  s.net.down.add("/api/client/profile");
  expect(profileIn(await w.context("ses_1"))).toBe("Mine.");

  // A service that does not answer: the session starts after 3 seconds with the accepted copy.
  s.net.down.clear();
  s.net.hang.add("/api/client/profile");
  const gets = () => s.sent.filter((r) => r.path === "/api/client/profile").length;
  const before = gets();
  let system: string[] | null = null;
  void w.context("ses_2").then((x) => void (system = x));
  await until(() => gets() > before);
  s.t.clock.advance(2999);
  await Bun.sleep(5);
  expect(system).toBeNull();
  s.t.clock.advance(1);
  await until(() => system !== null);
  expect(profileIn(system!)).toBe("Mine.");
});

test("a profile accepted by another account on this laptop is never used", async () => {
  const s = await pluginService(cleanups);
  await s.storage.set("profile_accepted", { digest: "d", body: "Another person's profile.", userId: s.b.user.id + 1 });
  s.net.down.add("/api/client/profile");
  const w = await pluginWindow(s, cleanups);
  expect(profileIn(await w.context("ses_1"))).toBeNull();
});

test("an account with no profile is not asked about one, and an accepted empty profile sends no profile text", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  expect(profileIn(await w.context("ses_1"))).toBeNull();
  await w.request("ses_1");
  await Bun.sleep(5);
  expect(w.asks("profile")).toEqual([]);

  await w.call("save_profile", { body: "Mine." });
  expect(await w.call("save_profile", { body: "" })).toMatchObject({ ok: true, output: { body: "" } });
  expect(await s.storage.get("profile_accepted")).toMatchObject({ body: "" });
  expect(await w.context("ses_2")).toEqual(["You are OpenCode."]);
  await w.request("ses_2");
  await Bun.sleep(5);
  expect(w.asks("profile")).toEqual([]);
});

test("/profile shows the accepted copy when the service cannot be reached", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  await w.call("save_profile", { body: "Mine." });
  s.net.down.add("/api/client/profile");
  expect(await w.call("profile", {})).toEqual({
    ok: true,
    output: { accepted: { digest: expect.any(String), body: "Mine.", updated_at: expect.any(String), updated_by: "self", updated_by_device: s.b.device.name }, current: null },
  });
});

test("a key another window stored in place of this window's is adopted before the profile is read, so no account's profile goes with another's key", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const shown = await w.call("profile", {});
  await w.call("save_profile", { body: "Person B's profile.", base_digest: shown.output.current.digest });
  expect(profileIn(await w.context("ses_1"))).toBe("Person B's profile.");
  // Another window signs Person C in on this laptop, and Person C has a profile of their own.
  const c = s.t.user("Person C");
  putProfile(s.t.ctx, c.user.id, "Person C's profile.", "admin", { kind: "setup" });
  await s.storage.set("device", c.key);
  // This window's next model call, in a session already read: Person B's profile is not sent with Person C's key.
  expect(profileIn(await w.context("ses_1"))).toBeNull();
  const request = await w.request("ses_1");
  expect(request.authorization).toBe(`Bearer ${c.key}`);
  while ((await w.snapshot()).account?.userId !== c.user.id) await Bun.sleep(1);
  expect(profileIn(await w.context("ses_3"))).toBeNull();
  await w.request("ses_3");
  await until(() => w.asks("profile").length > 0);
  expect(w.asks("profile")).toHaveLength(1);
  const shownToC = (await w.call("profile", {})).output;
  expect(shownToC).toMatchObject({ accepted: null, current: { body: "Person C's profile." } });
  expect(await w.call("accept_profile", { digest: shownToC.current.digest })).toEqual({ ok: true, output: {} });
  expect(await s.storage.get("profile_accepted")).toMatchObject({ body: "Person C's profile.", userId: c.user.id });
  expect(profileIn(await w.context("ses_4"))).toBe("Person C's profile.");
});
