import { afterEach, beforeEach, expect, test } from "bun:test";
import { SettingsResponse } from "@irl/shared";
import { SETTINGS, type SettingKey } from "../../src/settings";
import { SETTING_GROUPS } from "../../src/settings-info";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let adminKey: string;
beforeEach(() => {
  t = createTestContext();
  const admin = seedUser(t.ctx, { role: "admin", displayName: "Person A" });
  adminKey = seedDevice(t.ctx, admin.id, { withCode: true }).key;
});
afterEach(() => t.cleanup());

const KEYS = Object.keys(SETTINGS) as SettingKey[];
const get = async () => SettingsResponse.parse(await (await call(t.app, "GET", "/api/admin/settings", { key: adminKey })).json());

test("the catalog lists every setting once, in group order, with label, unit, value, default and JSON Schema", async () => {
  t.ctx.settings.set("booking.daily_cap_minutes", 240, { kind: "setup" });
  const { catalog } = await get();
  expect(catalog.map((s) => s.key).toSorted()).toEqual(KEYS.toSorted());
  const order = (s: (typeof catalog)[number]) => [SETTING_GROUPS.findIndex((g) => g === s.group), KEYS.findIndex((k) => k === s.key)] as const;
  expect(catalog).toEqual(catalog.toSorted((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]));
  expect(catalog.every((s) => order(s)[0] >= 0)).toBe(true);
  expect(catalog[0]).toEqual({
    key: "booking.daily_cap_minutes",
    group: "Booking",
    label: "Daily booking cap",
    unit: "minutes",
    value: 240,
    default: 300,
    schema: expect.objectContaining({ type: "integer", minimum: 15, maximum: 1440 }),
  });
  expect(catalog.find((s) => s.key === "client.min_version")).toMatchObject({ group: "Client", unit: "version", value: null, default: null });
  // The order of the values is a rule that JSON Schema cannot hold, so it is described.
  expect(catalog.find((s) => s.key === "walk_up.booking_warning_minutes")!.schema).toMatchObject({ maxItems: 3, description: "Write the largest first." });
});

test("every label is at most 40 characters, unique, and names no key", async () => {
  const labels = (await get()).catalog.map((s) => s.label);
  for (const label of labels) {
    expect(label.length).toBeLessThanOrEqual(40);
    expect(label).toMatch(/^[A-Z][^._]*$/);
  }
  expect(new Set(labels).size).toBe(KEYS.length);
});

test("the settings map is unchanged for older clients", async () => {
  expect((await get()).settings).toEqual(t.ctx.settings.all());
});

test("PUT /api/admin/settings/:key answers the whole SettingsResponse, catalog included", async () => {
  const res = await call(t.app, "PUT", "/api/admin/settings/client.min_version", { key: adminKey, body: { value: "0.3.0" } });
  expect(res.status).toBe(200);
  const body = SettingsResponse.parse(await res.json());
  expect(body).toEqual(await get());
  expect(body.settings["client.min_version"]).toBe("0.3.0");
  expect(body.catalog.find((s) => s.key === "client.min_version")!.value).toBe("0.3.0");
});
