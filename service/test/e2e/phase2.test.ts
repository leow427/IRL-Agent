import { afterEach, expect, spyOn, test } from "bun:test";
import { MACHINE_BUSY_STATUS, StreamEvent, type StatusResponse } from "@irl/shared";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSetup, type SetupIo } from "../../src/cli/setup";
import { startService } from "../../src/main";
import { STREAM_PING_MS } from "../../src/scheduler/stream-hub";
import { sseCompletion, startFakeEngine } from "../support/fake-engine";
import { FakeClock } from "../support/fake-clock";
import { TEST_DB } from "../support/test-db";
import { createFakeProbe } from "../support/harness";
import { flush, until } from "../support/wait";

const MIN = 60_000;
const STEP = 15 * MIN;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/**
 * Reads GET /api/client/events over real HTTP for as long as the server keeps it open, so the hub never sees a
 * backlog. Events and pings are collected as they arrive.
 */
async function openEvents(base: string, key: string) {
  const res = await fetch(`${base}/api/client/events`, { headers: { authorization: `Bearer ${key}` } });
  expect(res.status).toBe(200);
  const events: StreamEvent[] = [];
  let pings = 0;
  let closed = false;
  /** Frames that did not parse as a StreamEvent: kept, so they fail the test rather than vanish. */
  const errors: unknown[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    let buffer = "";
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        buffer += decoder.decode(r.value, { stream: true });
        for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (frame === ": ping") pings++;
          else {
            try {
              events.push(StreamEvent.parse(JSON.parse(frame.split("\n")[1]!.replace(/^data: /, ""))));
            } catch (e) {
              errors.push(e);
            }
          }
        }
      }
    } catch {
      // The server ends the stream at stop; the test checks closed() where that matters.
    }
    closed = true;
  })();
  return {
    events,
    errors,
    pings: () => pings,
    closed: () => closed,
    /** Waits for the next event of the type after the first `from` events, and returns it. */
    async next<T extends StreamEvent["type"]>(type: T, from: number): Promise<Extract<StreamEvent, { type: T }>> {
      const find = () => events.slice(from).find((e) => e.type === type);
      await until(() => find() !== undefined || errors.length > 0);
      if (errors.length > 0) throw errors[0];
      return find() as Extract<StreamEvent, { type: T }>;
    },
    close: () => void reader.cancel().catch(() => {}),
  };
}

/** Section 19, Phase 2: section 4 works end to end, over real HTTP with a fake clock, a fake engine and a fake probe. */
test("Phase 2 end to end: queue, offer, booking, warning, I'm here, restart mid-booking, release, audit, logs", async () => {
  const engine = await startFakeEngine(sseCompletion("hello from the fake", { prompt_tokens: 11, completion_tokens: 7 }));
  cleanups.push(engine.stop);
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-e2e2-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = join(dir, "secrets");
  const configPath = join(dir, "service.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      listen: { host: "127.0.0.1", port: 0, health_port: 0 },
      data_dir: join(dir, "data"),
      secrets_dir: secrets,
      lab_time_zone: "America/Chicago",
      engine: { base_url: engine.baseUrl, api_key_file: join(secrets, "engine-api-key"), upstream_model: "fake-upstream-model" },
      model: { public_name: "irl", context_tokens: 262144, max_output_tokens: 32768 },
    }),
  );

  // 2026-12-01T15:00:00Z, 09:00 in the lab. Setup runs on the same clock, so its code is valid for the service.
  const clock = new FakeClock();
  let out = "";
  const answers = ["0000000"];
  const io: SetupIo = { readLine: async () => answers.shift() ?? "", write: (t) => void (out += t), isElevated: () => true, clock };
  expect(await runSetup(["init", "--config", configPath], io)).toBe(0);
  expect(await runSetup(["create-admin", "--config", configPath, "--name", "Person A"], io)).toBe(0);
  const codeA = /One-time code for account \d+: (\S+)/.exec(out)?.[1];
  expect(codeA).toBeDefined();

  const logged = spyOn(console, "log").mockImplementation(() => {});
  cleanups.push(() => logged.mockRestore());
  const probe = createFakeProbe();
  let svc = await startService(configPath, { clock, probe: probe.probe, db: TEST_DB });
  cleanups.push(() => svc.stop());
  let base = `http://127.0.0.1:${svc.port}`;

  const api = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
  };
  const status = async (key: string) => (await api(key, "GET", "/api/client/status")).body as StatusResponse;
  const chat = async (key: string) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "irl", stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    return { status: res.status, text: await res.text() };
  };
  const enroll = async (studentId: string, code: string) => {
    const res = await fetch(`${base}/api/device/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ student_id: studentId, code, device_name: "Lab laptop", platform: "windows" }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { device_key: string }).device_key;
  };

  const keyA = await enroll("0000000", codeA!);
  const created = await api(keyA, "POST", "/api/admin/users", { display_name: "Person B", student_id: "0000001", role: "staff" });
  expect(created.status).toBe(201);
  const codeB = await api(keyA, "POST", `/api/admin/users/${created.body.user.id}/codes`);
  const keyB = await enroll("0000001", codeB.body.code);

  // B's stream: the first event is a status snapshot of a free machine.
  let streamB = await openEvents(base, keyB);
  const streams = [streamB];
  cleanups.push(() => streamB.close());
  let openedAt = clock.now();
  await streamB.next("status", 0);
  const first = streamB.events[0]!;
  expect(first.type === "status" && first.status.machine.phase).toBe("free");

  /** Moves the fake clock in steps, waiting at each for B's pings, so every frame before them has been read. */
  const pass = async (ms: number) => {
    const target = clock.now() + ms;
    while (clock.now() < target) {
      clock.advance(Math.min(MIN, target - clock.now()));
      await flush();
      const due = Math.floor((clock.now() - openedAt) / STREAM_PING_MS);
      await until(() => streamB.pings() >= due);
    }
  };

  // A walks up and holds the machine.
  const chatA = await chat(keyA);
  expect(chatA.status).toBe(200);
  expect(chatA.text).toContain("hello from the fake");
  expect((await status(keyA)).machine).toMatchObject({ state: "held", held_by_you: true, phase: "walk_up" });

  // B is refused as held, and the refusal does not queue B (section 4.5).
  const refused = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${keyB}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "irl", messages: [{ role: "user", content: "hi" }] }),
  });
  expect(refused.status).toBe(MACHINE_BUSY_STATUS);
  expect(refused.headers.get("retry-after")).toBeNull();
  const busy = (await refused.json()) as { error: { code: string; details: { reason: string } } };
  expect(busy.error).toMatchObject({ code: "machine_busy", details: { reason: "held" } });
  expect((await status(keyB)).queue).toEqual({ entries: [], your_position: null });

  // B joins: position 1, and A's turn is now limited to 15 minutes (S-08).
  const joinedAt = clock.now();
  expect((await api(keyB, "POST", "/api/client/queue")).body).toEqual({ position: 1, offered: false });
  expect((await status(keyA)).your_turn!.limit_at).toBe(new Date(joinedAt + 15 * MIN).toISOString());

  // A stays active so the quiet lapse (S-11) does not end the turn first; the 15-minute limit does.
  await pass(8 * MIN);
  expect((await chat(keyA)).status).toBe(200);
  const beforeOffer = streamB.events.length;
  await pass(7 * MIN);
  expect(clock.now()).toBe(joinedAt + 15 * MIN);
  await streamB.next("offer", beforeOffer);

  // B's request claims the offer and starts B's walk-up turn (S-18).
  const beforeTurn = streamB.events.length;
  expect((await chat(keyB)).status).toBe(200);
  expect((await streamB.next("turn_started", beforeTurn)).kind).toBe("walk_up");
  const afterB = await status(keyA);
  expect(afterB.machine.holder).toEqual({ display_name: "Person B" });
  expect(afterB.your_last_turn).toMatchObject({ reason: "queue_turn_over", ended_at: new Date(joinedAt + 15 * MIN).toISOString() });

  // A books an hour at the first 15-minute step at least 30 minutes ahead (S-17, S-26).
  const start = Math.ceil((clock.now() + 30 * MIN) / STEP) * STEP;
  const end = start + 60 * MIN;
  const booked = await api(keyA, "POST", "/api/client/bookings", { start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString() });
  expect(booked.status).toBe(201);
  const bookingId = booked.body.booking.id as number;

  // B keeps the walk-up turn active until the booking's warnings and start (S-12).
  while (clock.now() + 8 * MIN < start - 5 * MIN) {
    await pass(8 * MIN);
    expect((await chat(keyB)).status).toBe(200);
  }
  const beforeWarning = streamB.events.length;
  await pass(start - 5 * MIN - clock.now());
  expect((await streamB.next("card", beforeWarning)).card).toEqual({ type: "booking_warning", starts_at: new Date(start).toISOString(), minutes_before: 5, kind: "booking" });
  const beforeEnd = streamB.events.length;
  await pass(5 * MIN);
  expect((await streamB.next("turn_ended", beforeEnd)).reason).toBe("booking_starting");
  expect((await status(keyB)).your_last_turn).toMatchObject({ reason: "booking_starting", ended_at: new Date(start).toISOString() });
  expect((await status(keyA)).machine).toMatchObject({ phase: "reserved", reserved: { booking_id: bookingId, yours: true } });

  // "I'm here" starts A's booked turn without a prompt (S-14).
  const here = await api(keyA, "POST", "/api/client/here");
  expect(here.body.turn).toEqual({ kind: "booked", started_at: new Date(start).toISOString() });
  const before = (await status(keyA)).your_turn!;
  expect(before).toMatchObject({ kind: "booked", ends_at: new Date(end).toISOString() });

  // The workstation restarts mid-booking and is down for 20 minutes (V-14, Phase 2 part; S-22).
  svc.stop();
  await until(() => streamB.closed());
  clock.jump(20 * MIN);
  svc = await startService(configPath, { clock, probe: probe.probe, db: TEST_DB });
  base = `http://127.0.0.1:${svc.port}`;
  streamB = await openEvents(base, keyB);
  streams.push(streamB);
  openedAt = clock.now();
  await streamB.next("status", 0);

  // A still holds the booked turn, its end has not moved, and the quiet release moved by the downtime.
  const after = await status(keyA);
  expect(after.machine).toMatchObject({ phase: "booked", held_by_you: true });
  expect(after.your_turn).toMatchObject({
    kind: "booked",
    ends_at: new Date(end).toISOString(),
    quiet_release_at: new Date(Date.parse(before.quiet_release_at!) + 20 * MIN).toISOString(),
  });
  // The 20 minutes down return to the cap (S-15).
  const cap = (await api(keyA, "GET", "/api/client/bookings")).body.cap as Array<{ day: string; charged_ms: number }>;
  expect(cap.find((d) => d.day === "2026-12-01")!.charged_ms).toBe(40 * MIN);

  // Releasing early frees the rest of the booking (S-05).
  await pass(MIN);
  expect((await api(keyA, "POST", "/api/client/release")).body).toEqual({ released: true });
  expect((await status(keyA)).machine.phase).toBe("free");
  const own = (await api(keyA, "GET", "/api/client/bookings")).body.bookings as Array<{ id: number; state: string; end_reason: string }>;
  expect(own.find((b) => b.id === bookingId)).toMatchObject({ state: "released", end_reason: "early_end" });

  // The audit chain is intact and holds this run's admin actions.
  expect((await api(keyA, "GET", "/api/admin/audit/verify")).body).toMatchObject({ ok: true });
  const audit = (await api(keyA, "GET", "/api/admin/audit?limit=100")).body as { entries: Array<{ action: string }> };
  expect(audit.entries.map((e) => e.action)).toEqual([
    "user.created",
    "setup.admin_created",
    "setup.code_issued",
    "device.enrolled",
    "user.created",
    "code.issued",
    "device.enrolled",
  ]);

  for (const s of streams) expect(s.errors).toEqual([]);

  // No log line reports an error or carries a student ID, a device key or the engine key.
  const lines = logged.mock.calls.map((c) => String(c[0])).join("\n");
  expect(lines).toContain("service.started");
  expect(lines).not.toContain('"level":"error"');
  const engineKey = readFileSync(join(secrets, "engine-api-key"), "utf8").trim();
  for (const secret of ["0000000", "0000001", keyA, keyB, engineKey]) expect(lines).not.toContain(secret);
});
