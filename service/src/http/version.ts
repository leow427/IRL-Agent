import type { MiddlewareHandler } from "hono";
import { ApiError } from "../errors";
import type { AppEnv } from "./app";

/** PA-12. */
export const CLIENT_VERSION_HEADER = "X-IRL-Client-Version";
export const CLIENT_VERSION_PATTERN = /^[0-9A-Za-z.+-]{1,32}$/;

const NUMERIC_VERSION = /^\d+\.\d+\.\d+(?:[-+]|$)/;

/** Numeric MAJOR.MINOR.PATCH; anything after "-" or "+" is ignored. Both arguments must start with MAJOR.MINOR.PATCH. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[-+]/)[0]!.split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** Section 9.4: a client below client.min_version, or one that does not say its version while a minimum is set, is refused. */
export const checkClientVersion: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header(CLIENT_VERSION_HEADER);
  const version = header !== undefined && CLIENT_VERSION_PATTERN.test(header) ? header : null;
  const min = c.var.ctx.settings.get("client.min_version");
  if (min !== null && (version === null || !NUMERIC_VERSION.test(version) || compareVersions(version, min) < 0)) {
    throw new ApiError("client_too_old", "This client is too old. Update it to continue.");
  }
  c.set("clientVersion", version);
  await next();
};
