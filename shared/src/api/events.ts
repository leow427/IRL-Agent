import { z } from "zod";
import { StatusResponse } from "./client";
import { DeviceInfo } from "./device";
import { Card } from "./sharing";

/** Events the scheduler sends to one person (section 8.3). */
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

/**
 * One event on GET /api/client/events (section 8.3): a full status snapshot on connect and after every change, the
 * person's notifications, and new-device notices. Wire format: `event: <type>`, `data: <JSON of the whole event>`.
 */
export const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), status: StatusResponse }),
  ...NotifyEvent.options,
  z.object({ type: z.literal("device_notice"), device: DeviceInfo }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;
