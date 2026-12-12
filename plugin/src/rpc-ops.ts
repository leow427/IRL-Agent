/**
 * The input and output of every operation of the RPC method `call` (PA-88). The TUI part imports this with `import type`
 * only. Each later task adds its operations.
 */
export type RpcOps = { [op: string]: { input: unknown; output: unknown } };

/** The output of the RPC method `call`. */
export type CallResult = { ok: true; output: Record<string, unknown> } | { ok: false; code: string; message: string };
