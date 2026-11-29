import { afterEach, expect, test } from "bun:test";
import { startFakeModelServer, type FakeServer, type FakeServerOptions } from "../src/fake/server";
import { createStrataClient, GET_TIMEOUT_MS, UpstreamError } from "../src/strata/client";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

async function start(opts: FakeServerOptions): Promise<FakeServer> {
  fake = await startFakeModelServer(opts);
  return fake;
}

const req = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };

async function rejection(p: Promise<unknown>): Promise<UpstreamError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(UpstreamError);
    return e as UpstreamError;
  }
  throw new Error("expected a rejection");
}

test("client sends the bearer key only when one is configured", async () => {
  const seen: (string | null)[] = [];
  const spy: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization"));
      return fetch(input, init);
    },
    { preconnect: fetch.preconnect },
  );
  const f = await start({ script: () => ({ kind: "text", content: "ok" }), apiKey: "k1" });

  const keyed = createStrataClient({ baseUrl: f.url, apiKey: "k1", fetch: spy });
  expect((await keyed.chat(req)).status).toBe(200);
  expect(await keyed.modelId()).toBe("fake-model");

  const keyless = createStrataClient({ baseUrl: f.url, apiKey: null, fetch: spy });
  expect((await rejection(keyless.chat(req))).status).toBe(401);
  expect((await rejection(keyless.modelId())).status).toBe(401);

  expect(seen).toEqual(["Bearer k1", "Bearer k1", null, null]);
});

test("modelId returns the first id from /v1/models", async () => {
  const f = await start({ script: () => ({ kind: "text", content: "ok" }) });
  expect(await createStrataClient({ baseUrl: f.url, apiKey: null }).modelId()).toBe("fake-model");
});

test("activeRequests reads work.active from telemetry, and health reports reachability", async () => {
  const f = await start({ script: () => ({ kind: "stall", chunksBeforeStall: 1 }) });
  const client = createStrataClient({ baseUrl: `${f.url}/`, apiKey: null });
  expect(await client.activeRequests()).toBe(0);
  expect(await client.health()).toBe(true);
  const ac = new AbortController();
  const res = await client.chat({ ...req, stream: true }, ac.signal);
  expect(res.status).toBe(200);
  expect(await client.activeRequests()).toBe(1);
  ac.abort();
  await f.stop();
  fake = null;
  expect(await client.health()).toBe(false);
});

test("UpstreamError names status and code but never the body text", async () => {
  const f = await start({
    script: (_r, i) =>
      i === 0
        ? { kind: "error", status: 401, body: { error: { code: "account_disabled", message: "IRLMARK-BODY-1" } } }
        : { kind: "error", status: 503, body: "IRLMARK-BODY-2" },
  });
  const client = createStrataClient({ baseUrl: f.url, apiKey: null });

  const e1 = await rejection(client.chat(req));
  expect(e1.status).toBe(401);
  expect(e1.code).toBe("account_disabled");
  expect(e1.message).toBe("upstream returned HTTP 401 (account_disabled)");

  const e2 = await rejection(client.chat(req));
  expect(e2.status).toBe(503);
  expect(e2.code).toBeNull();
  expect(e2.message).toBe("upstream returned HTTP 503");

  for (const e of [e1, e2]) expect(`${e.message} ${e.stack} ${JSON.stringify(e)}`).not.toContain("IRLMARK");
});

test("a 200 reply that is not JSON throws without the body text on every GET", async () => {
  const marker: typeof fetch = Object.assign(async () => new Response("IRLMARK-BODY-6 {", { status: 200 }), { preconnect: fetch.preconnect });
  const client = createStrataClient({ baseUrl: "http://127.0.0.1:1", apiKey: null, fetch: marker });
  for (const [p, path] of [
    [client.modelId(), "/v1/models"],
    [client.activeRequests(), "/v1/telemetry"],
  ] as const) {
    let err: unknown = null;
    await p.catch((e) => (err = e));
    expect(err).toBeInstanceOf(Error);
    const e = err as Error;
    expect(e.message).toBe(`upstream sent a non-JSON reply to GET ${path}`);
    expect(`${e.message} ${e.stack} ${JSON.stringify(e)}`).not.toContain("IRLMARK");
  }
});

test("activeRequests gives up when its signal aborts", async () => {
  const hang: typeof fetch = Object.assign(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(init.signal!.reason))),
    { preconnect: fetch.preconnect },
  );
  const client = createStrataClient({ baseUrl: "http://127.0.0.1:1", apiKey: null, fetch: hang });
  let err: unknown = null;
  await client.activeRequests(AbortSignal.timeout(20)).catch((e) => (err = e));
  expect((err as Error).name).toBe("TimeoutError");
});

test("every GET is bounded by a timeout when the caller gives no signal", async () => {
  expect(GET_TIMEOUT_MS).toBe(10_000);
  const signals: (AbortSignal | null | undefined)[] = [];
  const spy: typeof fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      return Response.json({ data: [{ id: "m" }], work: { active: 0 } });
    },
    { preconnect: fetch.preconnect },
  );
  const client = createStrataClient({ baseUrl: "http://127.0.0.1:1", apiKey: null, fetch: spy });
  await client.modelId();
  await client.activeRequests();
  await client.health();
  expect(signals).toHaveLength(3);
  for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
});
