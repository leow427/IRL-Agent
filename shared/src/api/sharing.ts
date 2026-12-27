import { z } from "zod";

/** A card the client shows: the still-there card (S-10) or a warning before the turn ends (S-12). */
export const Card = z.discriminatedUnion("type", [
  z.object({ type: z.literal("still_there"), release_at: z.iso.datetime().nullable() }),
  z.object({
    type: z.literal("booking_warning"),
    starts_at: z.iso.datetime(),
    minutes_before: z.number().int(),
    /**
     * What ends the turn at `starts_at`: someone else's booking, a maintenance block (PA-41), or, at the end of the holder's
     * own booking, people waiting (PA-432). The last comes as an event only, never in a status.
     */
    kind: z.enum(["booking", "maintenance", "queue"]),
  }),
]);
export type Card = z.infer<typeof Card>;

/** POST /api/client/queue (S-18). `offered` is true when a free machine was offered to the caller at once (PA-37). */
export const QueueJoinResponse = z.object({ position: z.number().int(), offered: z.boolean() });
export type QueueJoinResponse = z.infer<typeof QueueJoinResponse>;

/** DELETE /api/client/queue (S-25). */
export const QueueLeaveResponse = z.object({ left: z.boolean() });
export type QueueLeaveResponse = z.infer<typeof QueueLeaveResponse>;

export const BookingState = z.enum(["scheduled", "active", "completed", "released", "no_show", "cancelled"]);
export type BookingState = z.infer<typeof BookingState>;

/**
 * A booking as the client sees it (S-19, S-23): times in UTC, ending in `Z`. `project` is filled for the caller's own
 * bookings and in the admin routes only, because section 11.2 shows a record's project to its person and admins only.
 */
export const BookingInfo = z.object({
  id: z.number().int(),
  owner: z.object({ display_name: z.string() }),
  yours: z.boolean(),
  start_at: z.iso.datetime(),
  end_at: z.iso.datetime(),
  state: BookingState,
  started_at: z.iso.datetime().nullable(),
  ended_at: z.iso.datetime().nullable(),
  end_reason: z.string().nullable(),
  project: z.object({ id: z.number().int(), name: z.string() }).nullable(),
});
export type BookingInfo = z.infer<typeof BookingInfo>;

/** POST /api/client/bookings. ISO 8601 in UTC ending in `Z`; another offset is refused (PA-51). The project must be active. */
export const CreateBookingRequest = z.object({ start_at: z.iso.datetime(), end_at: z.iso.datetime(), project_id: z.number().int().optional() });
export type CreateBookingRequest = z.infer<typeof CreateBookingRequest>;

/** POST /api/client/bookings/:id/extend (S-06). */
export const ExtendBookingRequest = z.object({ end_at: z.iso.datetime() });
export type ExtendBookingRequest = z.infer<typeof ExtendBookingRequest>;

export const BookingResponse = z.object({ booking: BookingInfo });
export type BookingResponse = z.infer<typeof BookingResponse>;

/** GET /api/client/bookings: the newest 500 own bookings, and the cap use of each local day up to the horizon. */
export const OwnBookingsResponse = z.object({
  bookings: z.array(BookingInfo),
  cap: z.array(z.object({ day: z.string(), charged_ms: z.number(), cap_ms: z.number() })),
});
export type OwnBookingsResponse = z.infer<typeof OwnBookingsResponse>;

/** GET /api/client/calendar. `from` defaults to now and `to` to now plus the horizon; the span is at most 14 days (PA-48). */
export const CalendarQuery = z.object({ from: z.iso.datetime().optional(), to: z.iso.datetime().optional() });
export type CalendarQuery = z.infer<typeof CalendarQuery>;

/** The booking settings the client needs to offer only choices the service accepts, and to say what follows (PA-98). */
export const BookingRules = z.object({
  step_minutes: z.number().int(),
  lead_minutes: z.number().int(),
  horizon_days: z.number().int(),
  daily_cap_minutes: z.number().int(),
  quiet_release_minutes: z.number().int(),
  still_there_lead_minutes: z.number().int(),
  /** How long the owner has to start a booking (S-04). A service before 0.6.0 does not send it. */
  no_show_minutes: z.number().int().optional(),
  /** How many people's bookings may overlap (S-21). A service before the seats does not send it, and allows one. */
  capacity: z.number().int().optional(),
});
export type BookingRules = z.infer<typeof BookingRules>;

export const CalendarResponse = z.object({
  bookings: z.array(BookingInfo),
  blocks: z.array(z.object({ id: z.number().int(), start_at: z.iso.datetime(), end_at: z.iso.datetime() })),
  time_zone: z.string(),
  rules: BookingRules,
});
export type CalendarResponse = z.infer<typeof CalendarResponse>;

/** POST /api/client/here: "I'm here" starts the reserved booking (S-14) or claims an offer (PA-35). */
export const HereResponse = z.object({ turn: z.object({ kind: z.enum(["walk_up", "booked"]), started_at: z.iso.datetime() }) });
export type HereResponse = z.infer<typeof HereResponse>;

/** POST /api/client/still-here: the card's "I'm still here" (S-09). Null while the timers are paused (S-22). */
export const StillHereResponse = z.object({ quiet_release_at: z.iso.datetime().nullable() });
export type StillHereResponse = z.infer<typeof StillHereResponse>;
