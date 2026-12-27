import { afterEach, expect, test } from "bun:test";
import { createEngineClient, createUpstreamSlot } from "../../src/gateway/upstream";
import { startFakeEngine } from "../support/fake-engine";

let stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops) s();
  stops = [];
});

const settled = () => new Promise((r) => setTimeout(r, 0));

test("the slot serves one at a time in arrival order", async () => {
  const slot = createUpstreamSlot();
  const order: number[] = [];
  const signal = new AbortController().signal;
  const r1 = await slot.acquire(signal, 1);
  const p2 = slot.acquire(signal, 2).then((r) => (order.push(2), r));
  const p3 = slot.acquire(signal, 3).then((r) => (order.push(3), r));
  expect(slot.waiting()).toBe(2);
  await settled();
  expect(order).toEqual([]);
  r1();
  r1(); // a second call releases nothing more
  const r2 = await p2;
  await settled();
  expect(order).toEqual([2]);
  expect(slot.waiting()).toBe(1);
  r2();
  (await p3)();
  expect(order).toEqual([2, 3]);
  expect(slot.waiting()).toBe(0);
  // Free again: the next acquire is immediate.
  (await slot.acquire(signal, 1))();
});

test("an aborted waiter leaves the line and never acquires", async () => {
  const slot = createUpstreamSlot();
  const r1 = await slot.acquire(new AbortController().signal, 1);
  const gone = new AbortController();
  let acquired = false;
  const p2 = slot.acquire(gone.signal, 2).then(() => void (acquired = true));
  const p3 = slot.acquire(new AbortController().signal, 3);
  gone.abort();
  await expect(p2).rejects.toBeDefined();
  expect(slot.waiting()).toBe(1);
  r1();
  (await p3)();
  expect(acquired).toBe(false);
  // An already aborted signal never joins the line.
  await expect(slot.acquire(gone.signal, 1)).rejects.toBeDefined();
  expect(slot.waiting()).toBe(0);
});

test("one request of each person and the capacity in total run at once, in arrival order", async () => {
  let capacity = 2;
  const slot = createUpstreamSlot(() => capacity);
  const { signal } = new AbortController();
  const order: string[] = [];
  const ask = (name: string, userId: number) => slot.acquire(signal, userId).then((release) => (order.push(name), release));
  const a1 = await ask("a1", 1);
  const a2 = ask("a2", 1);
  const b1 = ask("b1", 2);
  const c1 = ask("c1", 3);
  await settled();
  // The second request of person 1 waits for their first, and holds up nobody else.
  expect([order, slot.waiting()]).toEqual([["a1", "b1"], 2]);
  (await b1)();
  await settled();
  expect([order, slot.waiting()]).toEqual([["a1", "b1", "c1"], 1]);
  a1();
  await a2;
  expect(order).toEqual(["a1", "b1", "c1", "a2"]);
  // A lower capacity cuts nothing off, and lets the next one through once the count is below it.
  capacity = 1;
  const b2 = ask("b2", 2);
  (await c1)();
  await settled();
  expect(slot.waiting()).toBe(1);
  (await a2)();
  (await b2)();
  expect(slot.waiting()).toBe(0);
});

test("a capacity that cannot be read for a moment loses no slot: the last known one counts", async () => {
  let broken = false;
  const slot = createUpstreamSlot(() => {
    if (broken) throw new Error("disk I/O error");
    return 2;
  });
  const { signal } = new AbortController();
  const [a, b] = [await slot.acquire(signal, 1), await slot.acquire(signal, 2)];
  broken = true;
  const [c, d] = [slot.acquire(signal, 3), slot.acquire(signal, 4)];
  expect(slot.waiting()).toBe(2);
  a();
  (await c)();
  broken = false;
  (await d)();
  b();
  // Every slot is back, for the same people too.
  for (const userId of [1, 2, 3, 4]) (await slot.acquire(signal, userId))();
  expect(slot.waiting()).toBe(0);
});

test("the engine client posts to /v1/chat/completions with only its own key", async () => {
  const fake = await startFakeEngine({ kind: "json", body: { ok: true } });
  stops.push(fake.stop);
  const client = createEngineClient({ baseUrl: fake.baseUrl, apiKey: "engine-test-key" });
  const res = await client.chat({ model: "m", messages: [] }, new AbortController().signal);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  const { headers, body } = fake.received[0]!;
  expect(headers.authorization).toBe("Bearer engine-test-key");
  expect(headers["content-type"]).toBe("application/json");
  expect(body).toEqual({ model: "m", messages: [] });
});

test("aborting the signal aborts the upstream request", async () => {
  const fake = await startFakeEngine({ kind: "hang" });
  stops.push(fake.stop);
  const client = createEngineClient({ baseUrl: fake.baseUrl, apiKey: "k" });
  const ac = new AbortController();
  const p = client.chat({ model: "m", messages: [] }, ac.signal);
  while (fake.received.length === 0) await Bun.sleep(1);
  ac.abort();
  await expect(p).rejects.toBeDefined();
  while (fake.aborted() === 0) await Bun.sleep(1);
  expect(fake.aborted()).toBe(1);
});

test("the engine client turns off Bun's own fetch idle timeout, so the stall timer alone decides", async () => {
  const inits: RequestInit[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    inits.push(init);
    return new Response("{}");
  }) as unknown as typeof fetch;
  const client = createEngineClient({ baseUrl: "http://127.0.0.1:1", apiKey: "k", fetchImpl });
  await client.chat({ stream: true }, new AbortController().signal);
  await client.chat({}, new AbortController().signal);
  for (const init of inits) expect((init as RequestInit & { timeout?: unknown }).timeout).toBe(false);
});
