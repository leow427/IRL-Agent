import { afterEach, beforeEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { createEngineClient } from "../../src/gateway/upstream";
import { listQueue } from "../../src/scheduler/queue";
import { sseCompletion, startFakeEngine } from "../support/fake-engine";
import { call, TEST_ENGINE_KEY } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

let t: SharingTestContext;
let stopFake = () => {};
beforeEach(() => {
  t = createSharingTestContext();
});
afterEach(() => {
  stopFake();
  stopFake = () => {};
  t.cleanup();
});

const join = (key: string) => call(t.app, "POST", "/api/client/queue", { key });
const leave = (key: string) => call(t.app, "DELETE", "/api/client/queue", { key });

test("4.5: a refused request never joins the queue", async () => {
  const fake = await startFakeEngine(sseCompletion("hi"));
  stopFake = fake.stop;
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
  const a = t.user("Person A");
  const b = t.user("Person B");
  const chat = (key: string) => call(t.app, "POST", "/v1/chat/completions", { key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } });
  await (await chat(a.key)).text();
  const res = await chat(b.key);
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect((await res.json()).error.code).toBe("machine_busy");
  expect(listQueue(t.ctx.db)).toEqual([]);
});

test("S-18: joining is an explicit call and returns the position", async () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  const rb = await join(b.key);
  expect(rb.status).toBe(200);
  expect(await rb.json()).toEqual({ position: 1, offered: false });
  expect(await (await join(c.key)).json()).toEqual({ position: 2, offered: false });
});

test("joining twice keeps one place and the holder cannot join", async () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  await join(b.key);
  const joinedB = t.clock.now();
  await join(c.key);
  // Streams keep both listed while time passes.
  t.sharing.scheduler.setStreaming(b.user.id, true);
  t.sharing.scheduler.setStreaming(c.user.id, true);
  const limitAt = t.sharing.scheduler.deadlines().limitAt;
  t.clock.advance(5 * 60_000);
  t.engine.admit(a.user.id);
  expect(await (await join(b.key)).json()).toEqual({ position: 1, offered: false });
  expect(listQueue(t.ctx.db)[0]).toMatchObject({ user_id: b.user.id, joined_at: joinedB });
  expect(t.sharing.scheduler.deadlines().limitAt).toBe(limitAt);
  const res = await join(a.key);
  expect(res.status).toBe(409);
  expect((await res.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "holder" } });
  expect(listQueue(t.ctx.db).map((e) => e.user_id)).toEqual([b.user.id, c.user.id]);
});

test("joining a free machine produces an immediate offer", async () => {
  const b = t.user("Person B");
  expect(await (await join(b.key)).json()).toEqual({ position: 1, offered: true });
  expect(t.sharing.scheduler.phase()).toBe("offered");
  expect(t.events(b.user.id).at(-1)).toEqual({ type: "offer", expires_at: new Date(t.clock.now() + 2 * 60_000).toISOString() });
});

test("joining after an offer lapsed but before the wake fires gives a new place at the end", async () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  await join(b.key);
  await join(c.key);
  t.sharing.scheduler.setStreaming(b.user.id, true);
  t.sharing.scheduler.setStreaming(c.user.id, true);
  t.engine.release(a.user.id);
  // The wake timer has not fired: it stands for a real timer that fires late.
  t.clock.jump(2 * 60_000);
  const res = await join(b.key);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ position: 2, offered: false });
  expect(t.events(b.user.id)).toContainEqual({ type: "queue_removed", reason: "offer_lapsed" });
  expect(listQueue(t.ctx.db).map((e) => e.user_id)).toEqual([c.user.id, b.user.id]);
});

test("a holder whose quiet lapse is due but not yet applied can join", async () => {
  const a = t.user("Person A");
  t.engine.admit(a.user.id);
  t.clock.jump(10 * 60_000);
  const res = await join(a.key);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ position: 1, offered: true });
});

test("leaving removes the entry and an outstanding offer", async () => {
  const b = t.user("Person B");
  const c = t.user("Person C");
  await join(b.key);
  expect(t.sharing.scheduler.phase()).toBe("offered");
  const res = await leave(b.key);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ left: true });
  expect(listQueue(t.ctx.db)).toEqual([]);
  expect(t.sharing.scheduler.phase()).toBe("free");
  expect(await (await leave(b.key)).json()).toEqual({ left: false });
  // Leaving with an offer passes it to the next person.
  await join(b.key);
  await join(c.key);
  await leave(b.key);
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: c.user.id, offered_at: t.clock.now() }]);
});
