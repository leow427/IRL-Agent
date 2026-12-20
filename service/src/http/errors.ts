import { ERROR_HTTP_STATUS, type ErrorBody, type ErrorCode } from "@irl/shared";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ApiError } from "../errors";
import type { Logger } from "../log";
import type { AppEnv } from "./app";

export function errorResponse(code: ErrorCode, message: string, details?: Record<string, unknown>): Response {
  const body: ErrorBody = { error: details === undefined ? { code, message } : { code, message, details } };
  const retry = details?.retry_after_seconds;
  const headers = typeof retry === "number" ? { "retry-after": String(retry) } : undefined;
  return Response.json(body, { status: ERROR_HTTP_STATUS[code], headers });
}

export function installErrorHandling(app: Hono<AppEnv>, log: Logger): void {
  app.notFound(() => errorResponse("not_found", "Not found."));
  app.onError((err, c) => {
    if (err instanceof ApiError) return errorResponse(err.code, err.publicMessage, err.details);
    // How Hono's own middleware refuses a request, such as csrf() on the dashboard.
    if (err instanceof HTTPException) return err.getResponse();
    // Never the message: parser errors can quote request content.
    log.error("http.unhandled", { route: c.req.routePath, error_name: err.name });
    return errorResponse("internal_error", "Internal error.");
  });
}
