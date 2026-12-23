import type { Context, MiddlewareHandler } from "hono";
import { ApiError } from "../errors";
import { authenticateDeviceKey, hasFullRights, type DeviceRow } from "../identity/devices";
import type { UserRow } from "../identity/users";
import type { AppEnv } from "./app";

// base64url of 32 bytes is 43 characters (PA-09).
const BEARER = /^Bearer (irld_[A-Za-z0-9_-]{43})$/;

export const SIGN_IN_AGAIN = "Sign in again on this device.";

/** The account and device for the request's bearer key, or null. */
export function authenticateRequest(c: Context<AppEnv>): { user: UserRow; device: DeviceRow } | null {
  const key = BEARER.exec(c.req.header("authorization") ?? "")?.[1];
  return key === undefined ? null : authenticateDeviceKey(c.var.ctx, key);
}

/** Every failure has the same body, so a caller learns nothing about why a key was refused (PA-01). */
export const requireDevice: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = authenticateRequest(c);
  if (!auth) throw new ApiError("account_disabled", SIGN_IN_AGAIN);
  c.set("user", auth.user);
  c.set("device", auth.device);
  await next();
};

/**
 * Runs after requireDevice. Section 8.2: the role is checked on every admin call. D-40 (owner): only a device enrolled
 * with a code. Promotion already removes the account's devices and unused codes (updateUser); this is defence in depth.
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.user.role !== "admin" || !c.var.device.enrolled_with_code) throw new ApiError("forbidden", "This action needs an admin account.");
  await next();
};

/** Runs after requireDevice. Section 5.6 and the owner: a device under first-day limits cannot remove devices, sign browsers out of the booking page, change the code setting, edit the profile or issue codes. */
export const requireFullRights: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!hasFullRights(c.var.device, c.var.ctx.clock.now())) {
    throw new ApiError("restricted_device", "This device has limited rights for its first 24 hours.");
  }
  await next();
};
