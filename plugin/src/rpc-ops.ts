import type { HereResponse, ReleaseResponse, StillHereResponse } from "@irl/shared";

/**
 * The input and output of every operation of the RPC method `call` (PA-88). The TUI part imports this with `import type`
 * only. Each later task adds its operations.
 */
export type RpcOps = {
  /** S-18: join the queue for the paused requests (the Rejoin card). */
  rejoin: { input: Record<string, never>; output: Record<string, never> };
  /** S-25: answer the held requests as cancelled and leave the queue. */
  cancel_hold: { input: Record<string, never>; output: Record<string, never> };
  /** S-09: the still-there card's "I'm still here". */
  still_here: { input: Record<string, never>; output: StillHereResponse };
  /** S-05: the still-there card's "Release it now". */
  release: { input: Record<string, never>; output: ReleaseResponse };
  /** S-14 and PA-35: "I'm here" starts the person's booking, or claims the machine offered to them. */
  here: { input: Record<string, never>; output: HereResponse };
};

/** The output of the RPC method `call`. */
export type CallResult = { ok: true; output: Record<string, unknown> } | { ok: false; code: string; message: string };
