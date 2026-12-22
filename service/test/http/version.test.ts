import { afterEach, beforeEach, expect, test } from "bun:test";
import { CLIENT_VERSION_HEADER } from "@irl/shared";
import type { Context } from "hono";
import type { AppEnv } from "../../src/http/app";
import { CLIENT_VERSION_PATTERN, compareVersions } from "../../src/http/version";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let key: string;
beforeEach(() => {
  t = createTestContext();
  key = seedDevice(t.ctx, seedUser(t.ctx).id).key;
  const version = (c: Context<AppEnv>) => c.json({ version: c.var.clientVersion });
  t.app.get("/api/client/__version", version);
  t.app.get("/v1/__version", version);
  t.app.get("/api/device/__version", version);
});
afterEach(() => t.cleanup());

const withVersion = (v?: string) => ({ key, headers: (v === undefined ? {} : { [CLIENT_VERSION_HEADER]: v }) as Record<string, string> });

test("the header name and pattern are the plan's", () => {
  expect(CLIENT_VERSION_HEADER).toBe("X-IRL-Client-Version");
  expect(CLIENT_VERSION_PATTERN.test("1.2.3-beta+5")).toBe(true);
  expect(CLIENT_VERSION_PATTERN.test("1".repeat(33))).toBe(false);
  expect(CLIENT_VERSION_PATTERN.test("1.2.3 ")).toBe(false);
});

test("compareVersions compares numerically and ignores suffixes", () => {
  expect(compareVersions("2.10.0", "2.5.0")).toBeGreaterThan(0);
  expect(compareVersions("2.4.9", "2.5.0")).toBeLessThan(0);
  expect(compareVersions("2.5.0", "2.5.0")).toBe(0);
  expect(compareVersions("2.5.0-beta", "2.5.0")).toBe(0);
  expect(compareVersions("2.5.0+build.7", "2.5.0")).toBe(0);
  expect(compareVersions("3.0.0", "2.99.99")).toBeGreaterThan(0);
  expect(compareVersions("2.5.1", "2.5.0")).toBeGreaterThan(0);
});

test("no minimum set: any or no version passes", async () => {
  for (const v of [undefined, "0.0.1", "garbage", "1.2.3 4"]) {
    const res = await call(t.app, "GET", "/api/client/__version", withVersion(v));
    expect(res.status).toBe(200);
  }
});

test("the version is exposed when it matches the pattern, and null otherwise", async () => {
  const read = async (v?: string) => (await (await call(t.app, "GET", "/api/client/__version", withVersion(v))).json()).version;
  expect(await read("1.2.3-beta")).toBe("1.2.3-beta");
  expect(await read("garbage")).toBe("garbage");
  expect(await read(undefined)).toBeNull();
  expect(await read("1.2.3 4")).toBeNull();
  expect(await read("1".repeat(33))).toBeNull();
});

test("minimum 2.5.0: 2.4.9 and missing fail with client_too_old, 2.5.0 and 2.10.0 pass", async () => {
  t.ctx.settings.set("client.min_version", "2.5.0", { kind: "setup" });
  for (const path of ["/api/client/__version", "/v1/__version", "/api/device/__version"]) {
    for (const v of [undefined, "2.4.9", "2.4.0-rc.1", "garbage", "2.5", "1.2.3 4"]) {
      const res = await call(t.app, "GET", path, withVersion(v));
      expect(res.status).toBe(426);
      expect((await res.json()).error.code).toBe("client_too_old");
    }
    for (const v of ["2.5.0", "2.10.0", "2.5.0-beta", "10.0.0"]) {
      expect((await call(t.app, "GET", path, withVersion(v))).status).toBe(200);
    }
  }
});

test("the version check runs before the key check", async () => {
  t.ctx.settings.set("client.min_version", "2.5.0", { kind: "setup" });
  const res = await call(t.app, "GET", "/api/client/__version", { headers: { [CLIENT_VERSION_HEADER]: "1.0.0" } });
  expect(res.status).toBe(426);
  // And enrollment, which has no key, is checked too.
  expect((await call(t.app, "GET", "/api/device/__version", { headers: { [CLIENT_VERSION_HEADER]: "2.5.0" } })).status).toBe(200);
});

test("health is not version-checked", async () => {
  t.ctx.settings.set("client.min_version", "2.5.0", { kind: "setup" });
  expect((await call(t.app, "GET", "/healthz")).status).toBe(200);
});
