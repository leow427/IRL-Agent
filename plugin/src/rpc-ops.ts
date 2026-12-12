/**
 * The input and output of every operation of the RPC method `call` (PA-88). The TUI part imports this with `import type`
 * only. Each later task adds its operations.
 */
export type RpcOps = {
  /** S-18: join the queue for the paused requests (the Rejoin card). */
  rejoin: { input: Record<string, never>; output: Record<string, never> };
  /** S-25: answer the held requests as cancelled and leave the queue. */
  cancel_hold: { input: Record<string, never>; output: Record<string, never> };
};

/** The output of the RPC method `call`. */
export type CallResult = { ok: true; output: Record<string, unknown> } | { ok: false; code: string; message: string };
