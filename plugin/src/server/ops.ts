import type { z } from "zod";
import { IrlApiError } from "../core/api";
import type { CallResult, RpcOps } from "../rpc-ops";

/** One operation of the RPC method `call`: its input schema and its handler. */
export interface Op<I = any, O extends Record<string, unknown> = Record<string, unknown>> {
  input: z.ZodType<I>;
  run: (input: I) => Promise<O>;
}
export type Ops = Record<string, Op>;
/** The operations the TUI part knows, each with its own input and output. */
export type RpcOpTable = { [K in keyof RpcOps]: Op<RpcOps[K]["input"], RpcOps[K]["output"]> };

/**
 * Runs one operation for the TUI part. The input is validated first (PA-88). A failure becomes a code and a message for
 * the person: the service's own for an IRL error, a fixed one otherwise, never the input or an internal message.
 */
export async function callOp(ops: Ops, op: string, input: unknown): Promise<CallResult> {
  const handler = Object.hasOwn(ops, op) ? ops[op] : undefined;
  if (!handler) return { ok: false, code: "unknown_op", message: "This action is not available." };
  const parsed = handler.input.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_request", message: "The action was sent with invalid values." };
  try {
    return { ok: true, output: await handler.run(parsed.data) };
  } catch (e) {
    if (e instanceof IrlApiError) return { ok: false, code: e.code, message: e.message, ...(e.details && { details: e.details }) };
    return { ok: false, code: "internal_error", message: "Something went wrong in the IRL plugin." };
  }
}
