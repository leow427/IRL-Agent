import { z } from "zod";
import { ProjectInfo } from "./projects";
import { CalendarResponse, OwnBookingsResponse } from "./sharing";

/**
 * What passes between the public booking site and the workstation (D-62). The workstation makes every request: it posts
 * its answers to the site's `/workstation` and gets the next questions back. These five questions are all the site can ask.
 */
const session = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** A time may have any number of decimals, so its length is limited: the workstation refuses a reply above 64 KB. */
const time = z.iso.datetime().max(40);

export const SiteAsk = z.discriminatedUnion("type", [
  /** `code` is what the person typed: a student ID or a code from `/browser` (D-63). */
  z.strictObject({ type: z.literal("sign_in"), code: z.string().max(40) }),
  z.strictObject({ type: z.literal("sign_out"), session }),
  z.strictObject({ type: z.literal("view"), session }),
  z.strictObject({ type: z.literal("book"), session, start_at: time, end_at: time, project_id: z.number().int().optional() }),
  z.strictObject({ type: z.literal("cancel"), session, id: z.number().int().positive() }),
]);
export type SiteAsk = z.infer<typeof SiteAsk>;

export const SiteView = z.object({
  type: z.literal("view"),
  display_name: z.string(),
  now: z.iso.datetime(),
  calendar: CalendarResponse,
  /** The person's bookings that have not ended, those missed or cancelled by someone else in the last 24 hours, and their cap. */
  own: OwnBookingsResponse,
  /** Until when the person can start the booking whose time has come. Null when there is none, or while an outage holds the timer. */
  start_by: z.iso.datetime().nullable().optional(),
  projects: z.array(ProjectInfo),
});
export type SiteView = z.infer<typeof SiteView>;

export const SiteAnswer = z.discriminatedUnion("type", [
  z.object({ type: z.literal("signed_in"), session }),
  /** The student ID, the code or the session does not work, or no longer. */
  z.object({ type: z.literal("signed_out") }),
  SiteView,
  z.object({ type: z.literal("done") }),
  z.object({ type: z.literal("refused"), message: z.string() }),
]);
export type SiteAnswer = z.infer<typeof SiteAnswer>;

/** The ids are random, so an answer that arrives after the site was restarted belongs to no other question. */
const id = z.uuid();
/** More than one poll ever carries, as a limit on what either side reads. */
export const MAX_SITE_ASKS = 50;

export const SitePollRequest = z.object({ answers: z.array(z.object({ id, answer: SiteAnswer })).max(MAX_SITE_ASKS) });
export type SitePollRequest = z.infer<typeof SitePollRequest>;

export const SitePollResponse = z.object({ asks: z.array(z.object({ id, ask: SiteAsk })).max(MAX_SITE_ASKS) });
export type SitePollResponse = z.infer<typeof SitePollResponse>;

/** How long the site holds a poll with nothing to ask. */
export const SITE_POLL_HOLD_MS = 25_000;

/** GET /api/client/browsers: where the booking page is, null when it is not set up, and how many browsers are signed in. */
export const BrowsersResponse = z.object({ url: z.string().nullable(), signed_in: z.number().int() });
export type BrowsersResponse = z.infer<typeof BrowsersResponse>;

/** DELETE /api/client/browsers. */
export const SignOutBrowsersResponse = z.object({ signed_out: z.number().int() });
export type SignOutBrowsersResponse = z.infer<typeof SignOutBrowsersResponse>;
