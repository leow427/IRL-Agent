import { afterEach, beforeEach, expect, test } from "bun:test";
import { ErrorBody } from "@irl/shared";
import { ApiError } from "../../src/errors";
import { call, createTestContext } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

test("GET /healthz returns 200 with no details", async () => {
  const res = await call(t.app, "GET", "/healthz");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "ok" });
});

test("GET /healthz returns 503 with no details when the database does not answer", async () => {
  t.ctx.db.close();
  const res = await call(t.app, "GET", "/healthz");
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ status: "down" });
});

test("unknown route returns not_found envelope", async () => {
  const res = await call(t.app, "GET", "/nope");
  expect(res.status).toBe(404);
  expect(ErrorBody.parse(await res.json()).error.code).toBe("not_found");
});

test("an ApiError thrown in a handler maps to its code and status", async () => {
  t.app.get("/__forbidden", () => {
    throw new ApiError("forbidden", "Admins only.", { hint: 1 });
  });
  const res = await call(t.app, "GET", "/__forbidden");
  expect(res.status).toBe(403);
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(await res.json()).toEqual({ error: { code: "forbidden", message: "Admins only.", details: { hint: 1 } } });
});

test("an unexpected throw returns internal_error and logs only the error name and route pattern", async () => {
  t.app.get("/__throw/:id", () => {
    throw new Error("MARKER-7f3a");
  });
  const res = await call(t.app, "GET", "/__throw/MARKER-a?q=MARKER-b");
  expect(res.status).toBe(500);
  const body = await res.text();
  expect(body).not.toContain("MARKER");
  expect(ErrorBody.parse(JSON.parse(body)).error.code).toBe("internal_error");
  expect(t.logLines.join("\n")).not.toContain("MARKER");
  const unhandled = t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event === "http.unhandled");
  expect(unhandled).toHaveLength(1);
  expect(unhandled[0]).toMatchObject({ level: "error", route: "/__throw/:id", error_name: "Error" });
});

test("a thrown non-Error returns internal_error and logs only its type and route pattern", async () => {
  t.app.get("/__throw-string/:id", () => {
    throw "MARKER-s7"; // what fetch rejects with after AbortController.abort("...")
  });
  const res = await call(t.app, "GET", "/__throw-string/MARKER-a?q=MARKER-b");
  expect(res.status).toBe(500);
  const body = await res.text();
  expect(body).not.toContain("MARKER");
  expect(ErrorBody.parse(JSON.parse(body)).error.code).toBe("internal_error");
  expect(t.logLines.join("\n")).not.toContain("MARKER");
  const unhandled = t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event === "http.unhandled");
  expect(unhandled).toHaveLength(1);
  expect(unhandled[0]).toMatchObject({ level: "error", route: "/__throw-string/:id", error_name: "string" });
  expect(JSON.parse(t.logLines.at(-1)!)).toMatchObject({ event: "http.request", status: 500 });
});

test("an ApiError is not logged as unhandled", async () => {
  t.app.get("/__api", () => {
    throw new ApiError("invalid_request", "Bad.");
  });
  expect((await call(t.app, "GET", "/__api")).status).toBe(400);
  expect(t.logLines.join("\n")).not.toContain("http.unhandled");
});

test("request log lines carry method, route pattern, status and duration only", async () => {
  await call(t.app, "GET", "/healthz?x=MARKER-q1");
  const line = JSON.parse(t.logLines.at(-1)!);
  expect(Object.keys(line).sort()).toEqual(["duration_ms", "event", "level", "method", "route", "status", "ts"]);
  expect(line).toMatchObject({ method: "GET", route: "/healthz", status: 200 });
  expect(t.logLines.join("\n")).not.toContain("MARKER-q1");
});

test("request log uses the route pattern, never the concrete path", async () => {
  t.app.get("/__items/:id", (c) => c.json({}));
  await call(t.app, "GET", "/__items/MARKER-p9");
  expect(t.logLines.join("\n")).not.toContain("MARKER-p9");
  expect(JSON.parse(t.logLines.at(-1)!).route).toBe("/__items/:id");
});

test("an unknown path is not logged", async () => {
  await call(t.app, "GET", "/MARKER-u2");
  expect(t.logLines.join("\n")).not.toContain("MARKER-u2");
});
