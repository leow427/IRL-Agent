import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AdminReport } from "@irl/shared";
import { version } from "../../../service/package.json";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { until } from "../../../service/test/support/wait";
import { createIrlApi, IrlApiError, type IrlApi } from "../../src/core/api";
import { createLiveStatus } from "../../src/core/live-status";
import { notifyToToast } from "../../src/core/notify";
import type { NotifyEvent, StatusResponse, StreamEvent } from "../../src/core/replies";
import { nowLine } from "../../src/view/admin-bookings";
import { auditView } from "../../src/view/audit";
import { bookScreen, upcoming } from "../../src/view/booking";
import { activeCard, cardText } from "../../src/view/cards";
import { hardwareView } from "../../src/view/hardware";
import { peopleView } from "../../src/view/people";
import { queueScreen } from "../../src/view/queue";
import { reportLines, reportsView } from "../../src/view/reports";
import { settingsView } from "../../src/view/settings";
import { statusLine } from "../../src/view/status-line";
import { systemView } from "../../src/view/system";
import { usageView } from "../../src/view/usage";
import { NOW, state, TZ } from "../support/status-fixtures";

/** PA-423. `record-replies.ts` writes a set of replies for each release, and this client has to read every one of them. */
const FOLDER = join(import.meta.dir, "../fixtures/replies");
const sets = readdirSync(FOLDER).map((file) => ({ release: file.replace(/\.json$/, ""), replies: JSON.parse(readFileSync(join(FOLDER, file), "utf8")) as Record<string, unknown[]> }));
const NEW = "of_a_later_release";

/** Answers one call of the client with `reply`, as the service would send it. */
const calling = (answer: () => Response): IrlApi =>
  createIrlApi({ baseUrl: new URL("https://agent.example.org"), clientVersion: "0.3.0", fetch: async () => answer(), key: async () => "k", clock: new FakeClock() });
async function read(name: string, reply: unknown): Promise<unknown> {
  const api = calling(() => (reply === null ? new Response(null, { status: 204 }) : Response.json(reply)));
  // Two calls build their body or path from an argument.
  return await (api[name as keyof IrlApi] as (...a: unknown[]) => Promise<unknown>)({}, {});
}

/** What the live status makes of a stream that sends these frames: the events it passes on, and the statuses. */
async function stream(frames: unknown[]) {
  const text = [...frames, { type: "status", status: null }].map((f) => `event: x\ndata: ${JSON.stringify(f)}\n\n`).join("");
  const seen = { events: [] as StreamEvent[], statuses: [] as Array<StatusResponse | null>, error: undefined as unknown };
  const live = createLiveStatus({
    api: calling(() => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(text)) }), { headers: { "content-type": "text/event-stream" } })),
    clock: new FakeClock(),
    onEvent: (e) => void seen.events.push(e),
    onStatus: (s, _reachable, error) => void (seen.statuses.push(s), (seen.error = error)),
    onRefused: () => {},
  });
  live.start();
  // The last frame is a status that cannot be read.
  await until(() => seen.statuses.at(-1) === null);
  live.stop();
  return { events: seen.events, statuses: seen.statuses.slice(0, -1), error: seen.error };
}

/** What each screen draws from a reply. */
const none = new Map<number, string>();
const status = (reply: unknown) => {
  const s = reply as StatusResponse;
  const seen = state({ status: s });
  const now = Date.parse(s.now);
  const card = activeCard(seen);
  return [
    statusLine(seen, { modelIsIrl: true, modelLabel: "IRL" }, now),
    ...queueScreen(s, now),
    nowLine(s, TZ, now, [], null),
    ...(card === null ? [] : cardText(card, { now, tz: TZ, rules: s.rules }).lines),
  ];
};
const lines = (v: { header: string[]; rows: Array<{ lines: string[] }>; detail?: unknown }) => [...v.header, ...v.rows.flatMap((r) => r.lines)];
const DRAW: Record<string, (reply: any) => string[]> = {
  status,
  adminAudit: (r) => lines(auditView({ entries: r.entries, names: none, labels: new Map(), tz: TZ, chain: null, group: null, person: null, more: false })),
  adminHardware: hardwareView,
  adminReports: (r) => [...lines(reportsView(r, TZ)), ...r.reports.flatMap((x: AdminReport) => reportLines(x, TZ))],
  adminSettings: (r) => r.catalog.flatMap((s: { key: string }) => { const v = settingsView(r.catalog, s.key); return [...lines(v), ...v.detail]; }),
  adminSystem: (r) => systemView(r, "", null, []),
  adminUsers: (r) => lines(peopleView(r.users, [], { selfUserId: null, tz: TZ })),
  ownBookings: (r) => bookScreen(upcoming(r, 0), TZ, 0),
  usage: (r) => usageView(r, TZ, NOW),
};
const draw = (name: string, reply: unknown) => {
  const drawn = DRAW[name]?.(reply) ?? [];
  expect(drawn.filter((l) => /undefined|NaN|\[object/.test(l))).toEqual([]);
  return drawn;
};

/** `reply` once with a value of a later release in place of each text, and once with a field more in every object. */
function* later(reply: unknown, name: string, tried: Set<string>): Generator<{ place: string; reply: unknown }> {
  const texts: Array<{ path: Array<string | number>; value: string }> = [];
  const walk = (v: unknown, path: Array<string | number>): void => {
    if (typeof v === "string") texts.push({ path, value: v });
    else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) walk(x, [...path, Array.isArray(v) ? Number(k) : k]);
  };
  walk(reply, []);
  for (const { path, value } of texts) {
    // A time and a time zone are no lists of values, and their formats do not change.
    if (/^\d{4}-\d\d-\d\d/.test(value) || path.at(-1) === "time_zone") continue;
    const place = `${name}.${path.map((p) => (typeof p === "number" ? "[]" : p)).join(".")}: ${value.slice(0, 40)}`;
    // What the client draws for the machine depends on the fields around the changed one, so there every reply counts.
    if (tried.has(place) && !/status\.machine\./.test(place)) continue;
    tried.add(place);
    const copy = structuredClone(reply);
    const parent = path.slice(0, -1).reduce((o: any, k) => o[k], copy);
    parent[path.at(-1)!] = NEW;
    yield { place, reply: copy };
  }
  yield { place: `${name}: more fields`, reply: JSON.parse(JSON.stringify(reply), (_, v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v, [NEW]: { kind: NEW } } : v)) };
}

test("this release has a set of replies, with one of every call that the client makes", () => {
  // The stream's events have a list of their own, and `usageAsSent` is the request of `usage`.
  const calls = Object.keys(calling(() => new Response())).filter((name) => name !== "eventsResponse" && name !== "usageAsSent");
  // Missing after a change of the version: docs/runbooks/release.md says how to record it. An older set may lack a call.
  const present = sets.find((s) => s.release === version);
  expect(present, `no set of ${version}`).toBeDefined();
  expect(calls.filter((name) => !present!.replies[name])).toEqual([]);
});

for (const { release, replies } of sets) {
  test(`this client reads every reply of ${release}`, async () => {
    const { events, errors, ...calls } = replies;
    for (const [name, list] of Object.entries(calls)) {
      // A call that this client no longer makes needs no reader.
      if (!(name in calling(() => new Response()))) continue;
      for (const reply of list) {
        const got = await read(name, reply);
        if (reply !== null && name !== "models") expect(got).toMatchObject(reply as object);
        draw(name, got);
      }
    }
    const seen = await stream(events!);
    expect(seen.events).toHaveLength(events!.filter((e) => (e as { type: string }).type !== "status").length);
    expect(seen.statuses).not.toContain(null);
    for (const reply of errors!) {
      const { code, message } = (reply as { error: { code: string; message: string } }).error;
      expect(await calling(() => Response.json(reply, { status: 409 })).status().catch((e: IrlApiError) => [e.code, e.message])).toEqual([code, message]);
    }
  });

  test(`this client reads the replies of ${release} with an unknown value or a new field at any place`, async () => {
    const tried = new Set<string>();
    const { events, errors, ...calls } = replies;
    for (const [name, list] of Object.entries(calls)) {
      if (!(name in calling(() => new Response()))) continue;
      for (const reply of list) {
        if (reply === null) continue;
        for (const changed of later(reply, name, tried)) {
          const got = await read(name, changed.reply).catch((e) => Promise.reject(new Error(`${changed.place}: ${e}`)));
          const drawn = draw(name, got);
          // Neither a wrong claim nor an action for a state it does not know.
          if (/^status\.machine\.(phase|state):/.test(changed.place)) {
            expect(drawn.filter((l) => /free|yours to start|is ready|Nobody holds|j: join/.test(l)), changed.place).toEqual([]);
            expect(drawn[0]!.length, changed.place).toBeGreaterThan(10);
            expect(["here", "offer"]).not.toContain(activeCard(state({ status: got as StatusResponse }))?.type as string);
          }
        }
      }
    }

    const changed = events!.flatMap((e) => [...later(e, "events", tried)]);
    const seen = await stream(changed.map((c) => c.reply));
    const statuses = changed.filter((c) => (c.reply as { type: string }).type === "status");
    expect(statuses.length).toBeGreaterThan(20);
    expect(seen.statuses).toHaveLength(statuses.length);
    expect(seen.statuses).not.toContain(null);
    // Only an event of an unknown type is dropped.
    expect(seen.events).toHaveLength(changed.filter((c) => !["status", NEW].includes((c.reply as { type: string }).type)).length);
    for (const s of seen.statuses) draw("status", s);
    for (const e of seen.events) {
      if (e.type === "device_notice") continue;
      const toast = notifyToToast(e as NotifyEvent, state(), () => null, NOW);
      if (toast) expect(toast.message).not.toMatch(/undefined|NaN/);
    }

    for (const e of errors!.flatMap((r) => [...later(r, "errors", tried)])) {
      const { code, message } = (e.reply as { error: { code: string; message: string } }).error;
      const err: IrlApiError = await calling(() => Response.json(e.reply, { status: 409 })).status().catch((x) => x);
      expect([err.code as string, err.message, err.status], e.place).toEqual([code === NEW ? "unknown" : code, message, 409]);
    }
    // Many replies, which a busy machine reads in more than the default 5 seconds.
  }, 30_000);
}
