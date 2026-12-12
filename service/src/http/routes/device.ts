import { EnrollRequest, type AccountInfo, type DeviceInfo, type EnrollResponse } from "@irl/shared";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import type { ServiceContext } from "../../context";
import { ApiError } from "../../errors";
import type { DeviceRow } from "../../identity/devices";
import { enroll } from "../../identity/enrollment";
import type { UserRow } from "../../identity/users";
import type { AppEnv } from "../app";

export const iso = (ms: number): string => new Date(ms).toISOString();

/** The JSON body checked against a shared schema (section 8.2). Never the Zod issues: they can quote the input. */
export async function parseBody<S extends z.ZodType>(c: Context<AppEnv>, schema: S): Promise<z.infer<S>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (!parsed.success) throw new ApiError("invalid_request", "Invalid request.");
  return parsed.data;
}

export function parseQuery<S extends z.ZodType>(c: Context<AppEnv>, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new ApiError("invalid_request", "Invalid request.");
  return parsed.data;
}

/** A path id that is not a positive integer names no resource. */
export function parseId(raw: string, what: string): number {
  const id = /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : null;
  if (id === null) throw new ApiError("not_found", `${what} not found.`);
  return id;
}

export const toDeviceInfo = (d: DeviceRow): DeviceInfo => ({
  id: d.id,
  name: d.name,
  platform: d.platform,
  enrolled_at: iso(d.enrolled_at),
  last_used_at: iso(d.last_used_at),
  limited_until: d.limited_until === null ? null : iso(d.limited_until),
});

export const toAccountInfo = (u: UserRow): AccountInfo => ({
  id: u.id,
  display_name: u.display_name,
  role: u.role,
  // D-40: the admin role always requires a code, whatever the stored setting.
  require_code: { enabled: u.require_code, enforced_by_role: u.role === "admin" },
});

export function registerDevice(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.post("/api/device/enroll", async (c) => {
    // Only the body: a student ID in the query string is never read (section 5.2).
    const raw: unknown = await c.req.json().catch(() => undefined);
    const parsed = EnrollRequest.safeParse(raw);
    // Never the Zod issues: they can quote the submitted student ID.
    if (!parsed.success) throw new ApiError("invalid_request", "Invalid enrollment request.");
    const { key, device, user, firstDevice } = enroll(ctx, parsed.data);
    return c.json({ device_key: key, device: toDeviceInfo(device), user: toAccountInfo(user), first_device: firstDevice } satisfies EnrollResponse, 201);
  });
}
