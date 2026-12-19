import { z } from "zod";

const iso = z.iso.datetime();

/** The windows of the Usage screen, in lab-local days (PA-207). */
export const USAGE_DAYS = [7, 30, 90, 365] as const;
export type UsageDays = (typeof USAGE_DAYS)[number];

/** GET /api/admin/usage: the values of USAGE_DAYS, as the query writes them. */
export const AdminUsageQuery = z.object({ days: z.enum(["7", "30", "90", "365"]).default("30") });
export type AdminUsageQuery = z.infer<typeof AdminUsageQuery>;

/** One person's use (PA-206). Times are in milliseconds. */
export const PersonUsage = z.object({
  user_id: z.number(),
  display_name: z.string(),
  held_ms: z.number(),
  turns: z.number(),
  walk_up_turns: z.number(),
  booked_turns: z.number(),
  booked_ms: z.number(),
  used_ms: z.number(),
  no_shows: z.number(),
  quiet_releases: z.number(),
  requests: z.number(),
  busy_ms: z.number(),
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
});
export type PersonUsage = z.infer<typeof PersonUsage>;

/** The row with a null `project_id` is what names no project. A turn can serve several, so none has held time (PA-210). */
export const ProjectUsage = z.object({
  project_id: z.number().nullable(),
  name: z.string().nullable(),
  booked_ms: z.number(),
  requests: z.number(),
  busy_ms: z.number(),
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
});
export type ProjectUsage = z.infer<typeof ProjectUsage>;

/** People come by held time, highest first, and projects by machine time, with no project last. */
export const AdminUsageResponse = z.object({
  days: z.number(),
  from: iso,
  to: iso,
  time_zone: z.string(),
  totals: PersonUsage.omit({ user_id: true, display_name: true }),
  queue: z.object({ waits: z.number(), median_ms: z.number().nullable(), longest_ms: z.number().nullable() }),
  /** Held time by lab-local hour of the day. */
  hours: z.array(z.number()).length(24),
  people: z.array(PersonUsage),
  projects: z.array(ProjectUsage),
});
export type AdminUsageResponse = z.infer<typeof AdminUsageResponse>;
