import type { ServiceContext } from "../context";
import { getUser } from "../identity/users";
import type { Admission } from "./types";

/** A-2: the machine_busy message and details. Phase 2 replaces this body and keeps the signature. */
export function machineBusyBody(ctx: ServiceContext, a: Extract<Admission, { ok: false }>): { message: string; details: Record<string, unknown> } {
  const holder = a.holderUserId === null ? null : getUser(ctx.db, a.holderUserId);
  return {
    message: holder ? `The machine is in use by ${holder.display_name}.` : "The machine is not available right now.",
    details: { free_at: a.freeAt === null ? null : new Date(a.freeAt).toISOString(), queue_position: a.queuePosition },
  };
}
