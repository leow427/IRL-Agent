import { StreamEvent, type NotifyEvent } from "@irl/shared";
import type { Hono } from "hono";
import type { ServiceConfig } from "../../src/config";
import type { ServiceContext } from "../../src/context";
import type { AppEnv } from "../../src/http/app";
import type { DeviceRow } from "../../src/identity/devices";
import type { BookingRow, BookingState } from "../../src/scheduler/bookings";
import type { UserRow } from "../../src/identity/users";
import type { Sharing } from "../../src/scheduler/index";
import type { Wake } from "../../src/scheduler/model-monitor";
import type { TurnEngine } from "../../src/scheduler/turns";
import { sharingOf, telemetryOf } from "../../src/context";
import type { SettingKey } from "../../src/settings";
import { FakeClock } from "./fake-clock";
import { call, createTestContext, seedDevice, seedUser, type FakeEngineStatus, type FakeProbe } from "./harness";
import { openTestDb, reopenTestDb } from "./test-db";

export interface SharingTestContext {
  ctx: ServiceContext;
  clock: FakeClock;
  app: Hono<AppEnv>;
  sharing: Sharing;
  engine: TurnEngine;
  probe: FakeProbe;
  engineStatus: FakeEngineStatus;
  logLines: string[];
  /** An active staff account with one device; student IDs come from a counter. */
  user(name: string): { user: UserRow; key: string; device: DeviceRow };
  secondDevice(userId: number): { key: string; device: DeviceRow };
  /** Tracks a reply in flight on the turn, as the gateway does; returns its finish. */
  startReply(turnId: number): () => void;
  /** How many replies started with startReply were aborted. */
  abortedReplies(): number;
  /** The notify events sent to the person, in order. */
  events(userId: number): NotifyEvent[];
  /** Stops this runtime, lets downMs pass, and starts a new one on the same database file and clock. */
  restart(opts?: { downMs?: number; graceful?: boolean }): SharingTestContext;
  cleanup(): void;
}

type Opts = {
  config?: Partial<ServiceConfig>;
  settings?: Partial<Record<SettingKey, unknown>>;
  background?: boolean;
  start?: number;
  wake?: Wake;
};

/** createTestContext with the sharing helpers. Clock start 2026-12-01T15:00:00Z, lab time zone America/Chicago. */
export function createSharingTestContext(opts: Opts = {}): SharingTestContext {
  const clock = new FakeClock(opts.start);
  const t = build(opts, openTestDb(), clock, { n: 0, cleanup: () => {} });
  for (const [key, value] of Object.entries(opts.settings ?? {})) t.ctx.settings.set(key as SettingKey, value as never, { kind: "setup" });
  return t;
}

/** `shared` is common to a context and its restarts: the student ID counter, and the cleanup of the newest context. */
function build(opts: Opts, testDb: ReturnType<typeof openTestDb>, clock: FakeClock, shared: { n: number; cleanup(): void }): SharingTestContext {
  const base = createTestContext(opts.config, { testDb, clock, background: opts.background ?? false, wake: opts.wake });
  shared.cleanup = base.cleanup;
  const { ctx } = base;
  const sharing = sharingOf(ctx);
  const sent: Array<{ userId: number; event: NotifyEvent }> = [];
  sharing.scheduler.subscribe((e) => void (e.type === "notify" && sent.push({ userId: e.userId, event: e.event })));
  let aborted = 0;
  return {
    ctx,
    clock,
    app: base.app,
    sharing,
    engine: ctx.turns,
    probe: base.probe,
    engineStatus: base.engineStatus,
    logLines: base.logLines,
    user(name) {
      const user = seedUser(ctx, { displayName: name, studentId: String(shared.n++).padStart(7, "0") });
      return { user, ...seedDevice(ctx, user.id) };
    },
    secondDevice: (userId) => seedDevice(ctx, userId, { name: "Second laptop" }),
    startReply: (turnId) => ctx.turns.trackInflight(turnId, () => void aborted++),
    abortedReplies: () => aborted,
    events: (userId) => sent.filter((s) => s.userId === userId).map((s) => s.event),
    restart(r) {
      telemetryOf(ctx).stop();
      sharing.stop({ graceful: r?.graceful ?? false });
      // The service is down: nothing runs, so no timer fires.
      clock.jump(r?.downMs ?? 0);
      return build(opts, reopenTestDb(testDb), clock, shared);
    },
    // Any context of the chain cleans up the newest, whose database is the one still open.
    cleanup: () => shared.cleanup(),
  };
}

/**
 * A booking inserted directly, skipping the lead time, horizon, overlap and cap checks, for timer tests. An active or
 * completed booking started at its start; then the scheduler reconciles, so its wake timer covers the booking.
 */
export function seedBooking(t: SharingTestContext, ownerId: number, startAt: number, endAt: number, state: BookingState = "scheduled"): BookingRow {
  const started = state === "active" || state === "completed" ? startAt : null;
  const row = t.ctx.db.get<BookingRow>(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    ownerId,
    startAt,
    endAt,
    state,
    t.clock.now(),
    started,
    state === "completed" ? endAt : null,
  )!;
  t.sharing.scheduler.reconcile({ changed: true });
  return row;
}

/**
 * The service's last heartbeat, then a crash, `downMs` down, and a start on the same database. Open streams write
 * contact at every heartbeat (PA-39), as do replies in flight, and the clients reconnect after the restart.
 */
export function crashAndRestart(t: SharingTestContext, downMs: number): SharingTestContext {
  const streaming = t.sharing.scheduler.streamingUsers();
  for (const id of streaming) t.sharing.scheduler.touch(id);
  t.sharing.recordRepliesInFlight();
  t.sharing.heartbeat.beat();
  const t2 = t.restart({ downMs });
  for (const id of streaming) t2.sharing.scheduler.setStreaming(id, true);
  return t2;
}

/**
 * Opens GET /api/client/events through the app in memory. `next` returns the next event, of the given type if one is
 * named, skipping others, and rejects once the server has closed the stream. `ping` reads up to the next ping comment.
 */
export async function openStream(
  t: SharingTestContext,
  key: string,
): Promise<{ next(type?: StreamEvent["type"]): Promise<StreamEvent>; ping(): Promise<void>; close(): void }> {
  const res = await call(t.app, "GET", "/api/client/events", { key });
  if (res.status !== 200) throw new Error(`events answered ${res.status}`);
  if (res.headers.get("content-type") !== "text/event-stream") throw new Error("not an event stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Each frame is the text before a blank line: a ping comment, or `event:` and `data:` lines.
  const frame = async (): Promise<string> => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end !== -1) {
        const f = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return f;
      }
      const r = await reader.read();
      if (r.done) throw new Error("stream closed");
      buffer += decoder.decode(r.value, { stream: true });
    }
  };
  return {
    async next(type) {
      for (;;) {
        const f = await frame();
        if (f === ": ping") continue;
        const lines = f.split("\n");
        const name = lines[0]!.replace(/^event: /, "");
        const event = StreamEvent.parse(JSON.parse(lines.slice(1).map((l) => l.replace(/^data: /, "")).join("\n")));
        if (event.type !== name) throw new Error(`event line ${name} carries ${event.type}`);
        if (!type || event.type === type) return event;
      }
    },
    async ping() {
      while ((await frame()) !== ": ping");
    },
    close: () => void reader.cancel().catch(() => {}),
  };
}
