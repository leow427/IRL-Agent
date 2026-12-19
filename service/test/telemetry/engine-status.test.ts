import { expect, test } from "bun:test";
import { createEngineStatusReader, parseEngineStatus } from "../../src/telemetry/engine-status";

const MARKER = "MARKER-d07-status";
const GPU = { name: "Test GPU", util_pct: 42, used_mib: 20_000, total_mib: 24_576, temp_c: 61, power_w: 250.5 };
const STATUS = { engine: "0.7.2", uptime_s: 3600, machine: { gpu: GPU, ram: { used_gib: 30.5, total_gib: 64 } } };
const READING = {
  gpuName: "Test GPU",
  gpuUtilPct: 42,
  vramUsedMib: 20_000,
  vramTotalMib: 24_576,
  gpuTempC: 61,
  gpuPowerW: 250.5,
  ramUsedGib: 30.5,
  ramTotalGib: 64,
  engineUptimeS: 3600,
  engineVersion: "0.7.2",
};

const reader = (reply: () => Response | Promise<Response>, seen: Array<{ url: string; init: RequestInit }> = []) =>
  createEngineStatusReader({
    baseUrl: "http://127.0.0.1:8080",
    apiKey: "test-engine-key-0001",
    fetchImpl: (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return reply();
    }) as unknown as typeof fetch,
  });
const signal = new AbortController().signal;

test("the reader asks /v1/status with the engine key and never follows a redirect", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  expect(await reader(() => Response.json(STATUS), seen)(signal)).toEqual(READING);
  expect(seen).toEqual([
    { url: "http://127.0.0.1:8080/v1/status", init: { method: "GET", headers: { authorization: "Bearer test-engine-key-0001" }, redirect: "error", signal } },
  ]);
});

test("a reading takes only the listed fields: last_timings, activity and any request list are dropped", () => {
  const reading = parseEngineStatus({
    ...STATUS,
    machine: { ...STATUS.machine, note: MARKER, gpu: { ...GPU, process: MARKER } },
    last_timings: { prompt: MARKER },
    activity: MARKER,
    concurrency: { [MARKER]: 1 },
    requests: [{ prompt: MARKER }],
  });
  expect(reading).toEqual(READING);
  expect(JSON.stringify(reading)).not.toContain(MARKER);
});

test("a missing or non-numeric field reads as null, and a body that is not an object throws", () => {
  expect(parseEngineStatus({ engine: { version: "0.7.2" }, machine: { gpu: { name: 7, util_pct: 0, used_mib: "20000", total_mib: null, temp_c: Infinity } } })).toEqual({
    gpuName: null,
    gpuUtilPct: 0,
    vramUsedMib: null,
    vramTotalMib: null,
    gpuTempC: null,
    gpuPowerW: null,
    ramUsedGib: null,
    ramTotalGib: null,
    engineUptimeS: null,
    engineVersion: null,
  });
  for (const body of [null, undefined, "text", 7, true, []]) expect(() => parseEngineStatus(body)).toThrow();
});

test("a reply with none of the stored fields throws, even when the other fields are there", () => {
  for (const body of [{}, { machine: null }, { machine: { graphics: {} } }, { ...STATUS, machine: { gpu: { name: "Test GPU" }, ram: STATUS.machine.ram } }]) {
    expect(() => parseEngineStatus(body)).toThrow();
  }
  for (const field of ["util_pct", "used_mib", "total_mib", "temp_c", "power_w"]) expect(() => parseEngineStatus({ machine: { gpu: { [field]: 1 } } })).not.toThrow();
});

test("a name over 128 characters or a version over 64 reads as null", () => {
  const parse = (name: string, engine: string) => {
    const r = parseEngineStatus({ ...STATUS, engine, machine: { gpu: { ...GPU, name } } });
    return [r.gpuName, r.engineVersion];
  };
  expect(parse("g".repeat(128), "v".repeat(64))).toEqual(["g".repeat(128), "v".repeat(64)]);
  expect(parse("g".repeat(129), "v".repeat(65))).toEqual([null, null]);
});

test("an answer that is not 2xx, is not JSON, or is over 64 KiB, throws with its reason", async () => {
  await expect(reader(() => Response.json(STATUS, { status: 503 }))(signal)).rejects.toMatchObject({ reason: "status" });
  await expect(reader(() => new Response("<html>"))(signal)).rejects.toMatchObject({ reason: "body" });
  await expect(reader(() => new Response(null))(signal)).rejects.toMatchObject({ reason: "body" });
  const sized = (bytes: number) => {
    const json = JSON.stringify(STATUS);
    return new Response(json + " ".repeat(bytes - json.length));
  };
  expect(await reader(() => sized(65_536))(signal)).toEqual(READING);
  await expect(reader(() => sized(65_537))(signal)).rejects.toMatchObject({ reason: "body" });
});

test("a body over the limit is dropped without being read to its end", async () => {
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(16_384)), cancel: () => void (cancelled = true) });
  await expect(reader(() => new Response(endless))(signal)).rejects.toMatchObject({ reason: "body" });
  expect(cancelled).toBe(true);
});
