import { z } from "zod";

/** A card the client shows: the still-there card (S-10) or a warning before a booking or block (S-12). */
export const Card = z.discriminatedUnion("type", [
  z.object({ type: z.literal("still_there"), release_at: z.iso.datetime().nullable() }),
  z.object({ type: z.literal("booking_warning"), starts_at: z.iso.datetime(), minutes_before: z.number().int() }),
]);
export type Card = z.infer<typeof Card>;

/** Events the scheduler sends to one person (section 8.3). Task 9 adds `status` and `device_notice`. */
export const NotifyEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("turn_started"), turn_id: z.number().int(), kind: z.enum(["walk_up", "booked"]), booking_id: z.number().int().nullable() }),
  z.object({ type: z.literal("turn_ended"), turn_id: z.number().int(), reason: z.string(), grace_until: z.iso.datetime().nullable() }),
  z.object({ type: z.literal("offer"), expires_at: z.iso.datetime().nullable() }),
  z.object({ type: z.literal("booking_ready"), booking_id: z.number().int(), no_show_at: z.iso.datetime().nullable() }),
  z.object({ type: z.literal("card"), card: Card }),
  z.object({ type: z.literal("queue_removed"), reason: z.enum(["contact_timeout", "offer_lapsed"]) }),
  z.object({ type: z.literal("booking_cancelled"), booking_id: z.number().int(), by: z.enum(["admin", "maintenance"]) }),
]);
export type NotifyEvent = z.infer<typeof NotifyEvent>;
