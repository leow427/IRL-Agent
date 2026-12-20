import { afterEach, beforeEach, expect, test } from "bun:test";
import { localDay, projectsOfTurns, recordRequest, type RequestRecord } from "../../src/records/requests";
import { createTestContext, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const base = (userId: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
  userId,
  turnId: 1,
  startedAt: Date.UTC(2026, 11, 2, 3, 30),
  durationMs: 1000,
  busyMs: 800,
  ttftMs: 100,
  promptTokens: 10,
  completionTokens: 5,
  stream: true,
  outcome: "ok",
  errorCode: null,
  httpStatus: 200,
  clientVersion: "1.0.0",
  projectId: null,
  ...over,
});

test("localDay uses the given time zone", () => {
  expect(localDay(Date.UTC(2026, 11, 2, 3, 30), "America/Chicago")).toBe("2026-12-01");
  expect(localDay(Date.UTC(2026, 11, 2, 3, 30), "UTC")).toBe("2026-12-02");
  expect(localDay(Date.UTC(2026, 0, 1, 0, 0), "Asia/Tokyo")).toBe("2026-01-01");
});

test("a request record stores busy_ms", () => {
  const { id } = seedUser(t.ctx);
  recordRequest(t.ctx, base(id, { busyMs: 640 }));
  recordRequest(t.ctx, base(id, { busyMs: 0, outcome: "refused", errorCode: "machine_busy", httpStatus: 409 }));
  expect(t.ctx.db.all("SELECT busy_ms FROM requests ORDER BY id")).toEqual([{ busy_ms: 640 }, { busy_ms: 0 }]);
});

test("one row per model request, including refusals, with daily totals in the lab's local day", () => {
  const { id } = seedUser(t.ctx);
  // 2026-12-02T03:30Z is 2026-12-01 in America/Chicago.
  recordRequest(t.ctx, base(id));
  recordRequest(t.ctx, base(id, { durationMs: 500, busyMs: 300, promptTokens: null, completionTokens: null, outcome: "error", errorCode: "stalled", httpStatus: 503, ttftMs: null }));
  recordRequest(t.ctx, base(id, { durationMs: 50, busyMs: 40, turnId: null, promptTokens: null, completionTokens: null, outcome: "refused", errorCode: "machine_busy", httpStatus: 409 }));
  recordRequest(t.ctx, base(id, { durationMs: 200, busyMs: 0, promptTokens: 3, completionTokens: 1, outcome: "cancelled", errorCode: "client_disconnected", httpStatus: 499 }));
  // The next local day.
  recordRequest(t.ctx, base(id, { startedAt: Date.UTC(2026, 11, 2, 6, 0) }));

  const rows = t.ctx.db.all<Record<string, unknown>>("SELECT * FROM requests ORDER BY id");
  expect(rows.length).toBe(5);
  expect(rows[0]).toEqual({
    id: 1,
    user_id: id,
    turn_id: 1,
    started_at: Date.UTC(2026, 11, 2, 3, 30),
    duration_ms: 1000,
    ttft_ms: 100,
    prompt_tokens: 10,
    completion_tokens: 5,
    stream: 1,
    outcome: "ok",
    error_code: null,
    http_status: 200,
    client_version: "1.0.0",
    project_id: null,
    busy_ms: 800,
  });
  expect(rows[2]).toMatchObject({ turn_id: null, outcome: "refused", error_code: "machine_busy", prompt_tokens: null });

  const totals = t.ctx.db.all("SELECT * FROM daily_totals ORDER BY day");
  expect(totals).toEqual([
    // Refusals count only in refused_count, even with a non-zero busyMs; busy_ms is busyMs, not durationMs.
    { day: "2026-12-01", user_id: id, request_count: 3, refused_count: 1, error_count: 1, prompt_tokens: 13, completion_tokens: 6, busy_ms: 1100 },
    { day: "2026-12-02", user_id: id, request_count: 1, refused_count: 0, error_count: 0, prompt_tokens: 10, completion_tokens: 5, busy_ms: 800 },
  ]);
});

test("a turn keeps the machine time of each project, and of requests without one", () => {
  const { id } = seedUser(t.ctx);
  const add = (turnId: number, projectId: number | null, busyMs: number, over: Partial<RequestRecord> = {}) => recordRequest(t.ctx, base(id, { turnId, projectId, busyMs, ...over }));
  add(1, 2, 300);
  add(1, null, 500);
  add(1, 1, 200);
  add(1, 2, 400, { outcome: "error", errorCode: "stalled", httpStatus: 503 });
  // The client left before the engine was reached.
  add(1, null, 0, { outcome: "cancelled", errorCode: "client_disconnected", httpStatus: 499 });
  add(1, 3, 200);
  add(2, 2, 50);
  // Most machine time first, then by id. Turn 3 has no row.
  expect(projectsOfTurns(t.ctx.db, [1, 2, 3])).toEqual(
    new Map([
      [
        1,
        [
          { project_id: 2, request_count: 2, busy_ms: 700 },
          { project_id: null, request_count: 2, busy_ms: 500 },
          { project_id: 1, request_count: 1, busy_ms: 200 },
          { project_id: 3, request_count: 1, busy_ms: 200 },
        ],
      ],
      [2, [{ project_id: 2, request_count: 1, busy_ms: 50 }]],
    ]),
  );
  expect([...projectsOfTurns(t.ctx.db, [2]).keys()]).toEqual([2]);
  expect(projectsOfTurns(t.ctx.db, [])).toEqual(new Map());
});

test("a request recorded after its turn ended still counts for that turn", () => {
  const { id } = seedUser(t.ctx);
  const first = t.ctx.turns.admit(id);
  if (!first.ok) throw new Error("not admitted");
  t.ctx.turns.release(id);
  const second = t.ctx.turns.admit(id);
  if (!second.ok) throw new Error("not admitted");
  recordRequest(t.ctx, base(id, { turnId: first.turn.id, projectId: 1 }));
  expect(projectsOfTurns(t.ctx.db, [first.turn.id, second.turn.id])).toEqual(new Map([[first.turn.id, [{ project_id: 1, request_count: 1, busy_ms: 800 }]]]));
});

test("a refused request, or one without a turn, adds nothing to a turn's projects", () => {
  const { id } = seedUser(t.ctx);
  recordRequest(t.ctx, base(id, { projectId: 1, outcome: "refused", errorCode: "machine_busy", httpStatus: 409 }));
  recordRequest(t.ctx, base(id, { projectId: 1, turnId: null }));
  expect(t.ctx.db.all("SELECT * FROM turn_projects")).toEqual([]);
});

test("a request whose turn's projects cannot be written is not recorded at all", () => {
  const { id } = seedUser(t.ctx);
  t.ctx.db.exec("DROP TABLE turn_projects");
  expect(() => recordRequest(t.ctx, base(id, { projectId: 1 }))).toThrow("turn_projects");
  for (const table of ["requests", "daily_totals", "daily_project_totals"]) expect(t.ctx.db.all(`SELECT * FROM ${table}`)).toEqual([]);
});
