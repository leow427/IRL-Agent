import type { ServiceContext } from "../context";
import { getUser } from "../identity/users";
import { formatLocalTime } from "./lab-time";
import type { Admission } from "./types";

const ordinal = (n: number) => {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
};

/** A-2: the machine_busy message and details, with the PA-45 messages. */
export function machineBusyBody(ctx: ServiceContext, a: Extract<Admission, { ok: false }>): { message: string; details: Record<string, unknown> } {
  const until = a.freeAt === null ? "" : ` until ${formatLocalTime(a.freeAt, ctx.config.lab_time_zone)}`;
  const holder = a.holderUserId === null ? null : getUser(ctx.db, a.holderUserId);
  const seats = ctx.settings.get("machine.capacity");
  const one = {
    held: `The machine is in use by ${holder?.display_name ?? "another person"}${until}.`,
    reserved: `The machine is reserved for a booking${until}.`,
    offered: "The machine has been offered to the next person in line.",
    handover: "The machine is changing hands.",
    maintenance: `The machine is in maintenance${until}.`,
  };
  // S-21: with several seats, none of them is free for the person.
  const several = {
    held: `All ${seats} seats are in use${until}.`,
    reserved: `All ${seats} seats are taken or reserved${until}.`,
    offered: `All ${seats} seats are taken, and one is offered to the next person in line.`,
    handover: "A seat is changing hands.",
    maintenance: one.maintenance,
  };
  const place = a.queuePosition === null ? "" : ` You are ${ordinal(a.queuePosition)} in line.`;
  return {
    message: (seats > 1 ? several : one)[a.reason] + place,
    details: {
      free_at: a.freeAt === null ? null : new Date(a.freeAt).toISOString(),
      queue_position: a.queuePosition,
      reason: a.reason,
      free_at_may_move: a.freeAtMayMove ?? false,
    },
  };
}
