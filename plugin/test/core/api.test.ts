import { afterEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { seedDevice, seedUser } from "../../../service/test/support/harness";
import { flush } from "../../../service/test/support/wait";
import { createIrlApi, IrlApiError } from "../../src/core/api";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";

const contexts: Array<{ cleanup(): void }> = [];
function service() {
  const t = startTestService();
  contexts.push(t);
  return t;
}
afterEach(() => {
  for (const t of contexts.splice(0)) t.cleanup();
});

const HOUR = 60 * 60 * 1000;
/** The next start on the hour at least `afterMs` from now, as ISO 8601. */
const onHour = (now: number, afterMs: number) => new Date(Math.ceil((now + afterMs) / HOUR) * HOUR).toISOString();

test("every route of the Phase 3 contract answers through IrlApi and validates", async () => {
  const t = service();
  const a = t.user("Person A");
  // A later enrollment is a new-device notice on the first device.
  t.clock.advance(60_000);
  const enrolled = await t.api.enroll({ student_id: "0000000", device_name: "Laptop", platform: "macos" });
  expect(enrolled.first_device).toEqual(expect.any(Boolean));
  t.setKey(enrolled.device_key);

  expect((await t.api.me()).user.display_name).toBe("Person A");
  expect((await t.api.status()).machine.phase).toBe("free");
  expect(await t.api.models()).toEqual({ id: "irl", context: 32768, output: 4096 });
  expect((await t.api.notice()).notice.length).toBeGreaterThan(0);

  // The original device has full rights, and the new one is under first-day limits.
  t.setKey(a.key);
  expect((await t.api.deviceNotices()).notices).toEqual([expect.objectContaining({ id: enrolled.device.id })]);
  expect(await t.api.ackDeviceNotices(enrolled.device.enrolled_at)).toBeUndefined();
  expect((await t.api.deviceNotices()).notices).toEqual([]);
  // A free machine is offered at once, and "I am here" claims it.
  expect(await t.api.joinQueue()).toEqual({ position: 1, offered: true });
  expect((await t.api.here()).turn.kind).toBe("walk_up");
  expect(await t.api.release()).toEqual({ released: true });
  expect(await t.api.leaveQueue()).toEqual({ left: false });

  const now = t.clock.now();
  const cal = await t.api.calendar({ from: new Date(now).toISOString(), to: new Date(now + 24 * HOUR).toISOString() });
  expect(cal.time_zone).toBe("America/Chicago");
  expect((await t.api.calendar()).rules.step_minutes).toBe(15);

  const admin = seedUser(t.ctx, { role: "admin", studentId: "0000001", displayName: "Person B" });
  t.setKey(seedDevice(t.ctx, admin.id, { withCode: true }).key);
  const created = await t.api.adminCreateProject({ name: "Robot arm" });
  expect(created.project).toEqual({ id: expect.any(Number), name: "Robot arm", active: true });
  expect((await t.api.adminUpdateProject(created.project.id, { name: "Robot arms" })).project.name).toBe("Robot arms");
  expect((await t.api.adminProjects()).projects.map((p) => p.name)).toEqual(["Robot arms"]);

  t.setKey(a.key);
  expect((await t.api.projects()).projects.map((p) => p.id)).toEqual([created.project.id]);
  const booked = await t.api.book({ start_at: onHour(now, 2 * HOUR), end_at: onHour(now, 3 * HOUR), project_id: created.project.id });
  expect(booked.booking.project).toEqual({ id: created.project.id, name: "Robot arms" });
  const extended = await t.api.extend(booked.booking.id, { end_at: onHour(now, 4 * HOUR) });
  expect(extended.booking.end_at).toBe(onHour(now, 4 * HOUR));
  expect((await t.api.ownBookings()).bookings.map((b) => b.id)).toEqual([booked.booking.id]);
  const other = await t.api.book({ start_at: onHour(now, 5 * HOUR), end_at: onHour(now, 6 * HOUR) });
  expect(await t.api.cancelBooking(other.booking.id)).toBeUndefined();

  // At its start the booking waits for "I am here", and the still-there card shows after 25 quiet minutes.
  t.clock.advance(Date.parse(booked.booking.start_at) - now);
  expect((await t.api.status()).machine.phase).toBe("reserved");
  expect((await t.api.here()).turn.kind).toBe("booked");
  t.clock.advance(25 * 60 * 1000);
  expect((await t.api.status()).cards.map((c) => c.type)).toEqual(["still_there"]);
  expect((await t.api.stillHere()).quiet_release_at).toEqual(expect.any(String));
  expect(await t.api.release()).toEqual({ released: true });

  const put = await t.api.putProfile({ body: "Prefers short answers." });
  expect((await t.api.profile()).digest).toBe(put.digest);
  expect((await t.api.usage()).profile.body).toBe("Prefers short answers.");

  const devices = await t.api.devices();
  expect(devices.devices).toHaveLength(2);
  expect((await t.api.setRequireCode(true)).require_code.enabled).toBe(true);
  expect((await t.api.issueCode()).code).toEqual(expect.any(String));
  expect(await t.api.removeDevice(enrolled.device.id)).toBeUndefined();
  expect((await t.api.devices()).devices).toHaveLength(1);
});

test("the event stream opens through IrlApi", async () => {
  const t = service();
  t.setKey(t.user("Person A").key);
  const ac = new AbortController();
  const res = await t.api.eventsResponse(ac.signal);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  ac.abort();
});

test("an error envelope becomes IrlApiError with the service's code and message", async () => {
  const t = service();
  t.user("Person A");
  const err = await t.api.enroll({ student_id: "0000009", device_name: "Laptop", platform: "macos" }).catch((e) => e);
  expect(err).toBeInstanceOf(IrlApiError);
  expect(err.code).toBe("enrollment_failed");
  expect(err.status).toBe(401);
  expect(err.message.length).toBeGreaterThan(0);

  // No key: the service refuses the client routes and the event stream.
  expect(await t.api.me().catch((e) => e.code)).toBe("account_disabled");
  expect(await t.api.eventsResponse(new AbortController().signal).catch((e) => e.code)).toBe("account_disabled");
});

test("a refused request keeps the service's details", async () => {
  const clock = new FakeClock();
  const api = createIrlApi({
    baseUrl: new URL("https://agent.example.org"),
    clientVersion: TEST_CLIENT_VERSION,
    fetch: async () =>
      Response.json({ error: { code: "machine_busy", message: "In use.", details: { queue_position: 1 } } }, { status: MACHINE_BUSY_STATUS }),
    key: async () => "k",
    clock,
  });
  const err = await api.status().catch((e) => e);
  expect([err.code, err.status, err.message, err.details]).toEqual(["machine_busy", MACHINE_BUSY_STATUS, "In use.", { queue_position: 1 }]);
});

test("PA-423: a reply that is not of the service fails with invalid_response, and one of a service that does not match with version_mismatch", async () => {
  for (const [reply, code] of [
    [Response.json({ user: "nobody" }), "version_mismatch"],
    [new Response("<html>", { status: 500 }), "invalid_response"],
    [new Response("not json"), "invalid_response"],
  ] as const) {
    const api = createIrlApi({ baseUrl: new URL("https://agent.example.org"), clientVersion: "0.3.0", fetch: async () => reply, key: async () => "k", clock: new FakeClock() });
    expect(await api.me().catch((e) => [e instanceof IrlApiError, e.code])).toEqual([true, code]);
  }
});

test("a fetch that throws fails with code network", async () => {
  const api = createIrlApi({
    baseUrl: new URL("https://agent.example.org"),
    clientVersion: "0.3.0",
    fetch: async () => {
      throw new TypeError("connection refused");
    },
    key: async () => "k",
    clock: new FakeClock(),
  });
  expect(await api.status().catch((e) => [e instanceof IrlApiError, e.code, e.status])).toEqual([true, "network", 0]);
});

/** An API whose fetch answers as `fetch` says, and the failures it reports. */
function reporting(fetch: () => Promise<Response>) {
  const clock = new FakeClock();
  const failures: string[] = [];
  const api = createIrlApi({ baseUrl: new URL("https://agent.example.org"), clientVersion: "0.3.0", fetch, key: async () => "k", clock, onFailure: (operation, code) => void failures.push(`${operation} ${code}`) });
  return { api, clock, failures };
}
const failing = (code: string) => reporting(() => Promise.reject(Object.assign(new TypeError("failed"), { code })));

test("a 502, 503 or 504 without the service's envelope is a failed connection, and one with it is the service's answer", async () => {
  for (const status of [502, 503, 504]) {
    const { api, failures } = reporting(async () => new Response("<html>", { status }));
    expect(await api.me().catch((e) => [e.code, e.status, e.message])).toEqual(["network", 0, "The lab service cannot be reached. Check that this laptop is on the makerspace Wi-Fi."]);
    expect(failures).toEqual([`GET /api/client/me http_${status}`]);
  }
  const { api } = reporting(async () => Response.json({ error: { code: "model_unavailable", message: "No model." } }, { status: 503 }));
  expect(await api.me().catch((e) => [e.code, e.status, e.message])).toEqual(["model_unavailable", 503, "No model."]);
});

test("PA-408: a reply of 500 and above is a failure, and a refusal is not", async () => {
  for (const [status, reported] of [[500, true], [503, true], [499, false], [409, false]] as const) {
    const { api, failures } = reporting(async () => Response.json({ error: { code: "invalid_state", message: "No." } }, { status }));
    await api.me().catch(() => {});
    expect(failures).toEqual(reported ? ["GET /api/client/me invalid_state"] : []);
  }
});

test("a certificate error is named, and no other failure is taken for one", async () => {
  for (const code of ["DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]) {
    const { api, failures } = failing(code);
    const err = await api.me().catch((e) => e);
    expect([err.code, err.message]).toEqual(["certificate", `The certificate of the lab service was not accepted (${code}). Check the date and time on this laptop. If they are right, type /report to see whom to ask.`]);
    expect(failures).toEqual([`GET /api/client/me ${code}`]);
  }
  for (const code of ["ECONNREFUSED", "ENOTFOUND", "EPROTO"]) expect(await failing(code).api.me().catch((e) => e.code)).toBe("network");
});

test("a reported failure names the route without its numbers or its query, and never the text of an error", async () => {
  const { api, clock, failures } = reporting(() => new Promise<Response>(() => {}));
  const calls = [api.cancelBooking(12), api.adminBookings("2026-12-01", "2026-12-02")].map((p) => p.catch(() => {}));
  await flush();
  clock.advance(15_000);
  await Promise.all(calls);
  expect(failures).toEqual(["DELETE /api/client/bookings/:id timeout", "GET /api/admin/bookings timeout"]);

  const odd = reporting(() => Promise.reject(Object.assign(new Error("secret"), { code: "see https://host/?q=secret" })));
  await odd.api.me().catch(() => {});
  expect(odd.failures).toEqual(["GET /api/client/me Error"]);
  const unreadable = reporting(async () => new Response("secret"));
  await unreadable.api.me().catch(() => {});
  expect(unreadable.failures).toEqual(["GET /api/client/me unreadable_200"]);
  // PA-423: so is an answer of a service that does not match.
  const other = reporting(async () => Response.json({ user: "nobody" }));
  await other.api.me().catch(() => {});
  expect(other.failures).toEqual(["GET /api/client/me unreadable_200"]);
});

test("a refusal, or a stream its caller closes, is not reported as a failure", async () => {
  const refused = reporting(async () => Response.json({ error: { code: "invalid_state", message: "No." } }, { status: 409 }));
  await refused.api.release().catch(() => {});
  expect(refused.failures).toEqual([]);
  const ac = new AbortController();
  const closed = reporting(() => new Promise((_, reject) => ac.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
  const stream = closed.api.eventsResponse(ac.signal).catch(() => {});
  await flush();
  ac.abort();
  await stream;
  expect(closed.failures).toEqual([]);
});

function hangingApi(timeoutMs?: number) {
  const clock = new FakeClock();
  const requests: Request[] = [];
  const api = createIrlApi({
    baseUrl: new URL("https://agent.example.org"),
    clientVersion: "0.3.0",
    // Never answers on its own.
    fetch: (req) => (requests.push(req), new Promise<Response>(() => {})),
    key: async () => "k",
    clock,
    timeoutMs,
  });
  return { api, clock, requests };
}

test("a request that hangs fails with code network after the timeout on the injected clock", async () => {
  const { api, clock, requests } = hangingApi();
  let result: unknown = "pending";
  api.status().catch((e) => void (result = e));
  await flush();
  clock.advance(14_999);
  await flush();
  expect(result).toBe("pending");
  clock.advance(1);
  await flush();
  expect(result).toBeInstanceOf(IrlApiError);
  expect((result as IrlApiError).code).toBe("network");
  expect(requests[0]!.signal.aborted).toBe(true);
  expect(clock.pendingTimers()).toBe(0);

  const custom = hangingApi(500);
  let late: unknown = "pending";
  custom.api.me().catch((e) => void (late = e));
  await flush();
  custom.clock.advance(500);
  await flush();
  expect((late as IrlApiError).code).toBe("network");
});

test("PA-339: running a backup waits longer than the service gives one", async () => {
  const { api, clock } = hangingApi();
  let result: unknown = "pending";
  api.adminRunBackup().catch((e) => void (result = e));
  await flush();
  clock.advance(4 * 60_000);
  await flush();
  expect(result).toBe("pending");
  clock.advance(30_000);
  await flush();
  expect((result as IrlApiError).code).toBe("network");
});

test("the timeout covers reading the body, and is cleared after a reply", async () => {
  const clock = new FakeClock();
  const body = new ReadableStream({ start: () => {} });
  const api = createIrlApi({
    baseUrl: new URL("https://agent.example.org"),
    clientVersion: "0.3.0",
    fetch: async () => new Response(body, { headers: { "content-type": "application/json" } }),
    key: async () => "k",
    clock,
  });
  let result: unknown = "pending";
  api.me().catch((e) => void (result = e));
  await flush();
  clock.advance(15_000);
  await flush();
  expect((result as IrlApiError).code).toBe("network");

  const t = service();
  t.setKey(t.user("Person A").key);
  await t.api.me();
  expect(t.clock.timerDelays()).not.toContain(15_000);
});

test("the event stream's timeout covers the response headers only", async () => {
  const { api, clock } = hangingApi();
  let result: unknown = "pending";
  api.eventsResponse(new AbortController().signal).catch((e) => void (result = e));
  await flush();
  clock.advance(15_000);
  await flush();
  expect((result as IrlApiError).code).toBe("network");

  // Once the headers arrive, a silent stream stays open past the timeout until the caller aborts it.
  const open = new FakeClock();
  let seen: Request | undefined;
  const streaming = createIrlApi({
    baseUrl: new URL("https://agent.example.org"),
    clientVersion: "0.3.0",
    fetch: async (req) => ((seen = req), new Response(new ReadableStream({ start: () => {} }), { headers: { "content-type": "text/event-stream" } })),
    key: async () => "k",
    clock: open,
  });
  const ac = new AbortController();
  const res = await streaming.eventsResponse(ac.signal);
  open.advance(60_000);
  expect(seen!.signal.aborted).toBe(false);
  expect(res.status).toBe(200);
  ac.abort();
  expect(seen!.signal.aborted).toBe(true);
});

test("every call sends the client version, and the key only when there is one", async () => {
  const seen: Request[] = [];
  let key: string | null = null;
  const api = createIrlApi({
    baseUrl: new URL("https://agent.example.org"),
    clientVersion: "0.3.0",
    fetch: async (req) => (seen.push(req), Response.json({ notice: "n", usage_rules: "r" })),
    key: async () => key,
    clock: new FakeClock(),
  });
  await api.notice();
  key = "device-key";
  await api.notice();
  expect(seen.map((r) => [r.url, r.headers.get("x-irl-client-version"), r.headers.get("authorization")])).toEqual([
    ["https://agent.example.org/api/client/notice", "0.3.0", null],
    ["https://agent.example.org/api/client/notice", "0.3.0", "Bearer device-key"],
  ]);

  // Against the real service: the minimum version is checked against the header.
  const t = service();
  t.setKey(t.user("Person A").key);
  t.ctx.settings.set("client.min_version", "0.3.0", { kind: "setup" });
  expect((await t.api.me()).user.display_name).toBe("Person A");
  t.ctx.settings.set("client.min_version", "0.4.0", { kind: "setup" });
  expect(await t.api.me().catch((e) => e.code)).toBe("client_too_old");
});

test("PA-423: a code of a later release keeps the service's message and status, and is no failure below 500", async () => {
  const later = (status: number) => reporting(async () => Response.json({ error: { code: "lab_closed", message: "The lab is closed today.", details: { until: "Monday" }, more: 1 } }, { status }));
  for (const status of [409, 503]) {
    const { api, failures } = later(status);
    expect(await api.me().catch((e) => [e.code, e.status, e.message, e.details])).toEqual(["unknown", status, "The lab is closed today.", { until: "Monday" }]);
    expect(failures).toHaveLength(status === 503 ? 1 : 0);
  }
});

test("PA-423: a request that an older service does not have is told from a thing that was not found", async () => {
  const t = service();
  const a = t.user("Person A");
  const old = createIrlApi({ baseUrl: new URL("https://agent.example.org"), clientVersion: TEST_CLIENT_VERSION, key: async () => a.key, clock: t.clock, fetch: async (req) => t.app.request("/api/client/of-a-later-release", { method: req.method, headers: req.headers }) });
  expect(await old.projects().catch((e) => [e.code, e.status, e.message])).toEqual(["not_found", 404, "The lab service does not know this request. It may be older than this client. Tell an admin. /report shows whom to ask."]);
  t.setKey(a.key);
  expect(await t.api.cancelBooking(9).catch((e) => [e.code, e.message])).toEqual(["not_found", "Booking not found."]);
});
