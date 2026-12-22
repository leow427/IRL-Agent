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

/** The windows of the Hardware screen (PA-208). */
export const HARDWARE_WINDOWS = ["1h", "24h", "7d", "30d", "365d"] as const;
export type HardwareWindow = (typeof HARDWARE_WINDOWS)[number];
/** Points per series, whatever the window. */
export const HARDWARE_POINTS = 72;

/** GET /api/admin/hardware */
export const AdminHardwareQuery = z.object({ window: z.enum(HARDWARE_WINDOWS).default("24h") });
export type AdminHardwareQuery = z.infer<typeof AdminHardwareQuery>;

/** A null point has no reading, or is older than the records. */
const Points = z.array(z.number().nullable()).length(HARDWARE_POINTS);
const MinMax = z.object({ avg: Points, max: Points });

/** The engine's last good reading, with the time it was taken. */
export const CurrentReading = z.object({
  at: iso,
  gpu_name: z.string().nullable(),
  gpu_util_pct: z.number().nullable(),
  vram_used_mib: z.number().nullable(),
  vram_total_mib: z.number().nullable(),
  gpu_temp_c: z.number().nullable(),
  gpu_power_w: z.number().nullable(),
  ram_used_gib: z.number().nullable(),
  ram_total_gib: z.number().nullable(),
  /** Always null since F-2 of the Phase 4 acceptance run: Basalt gives no true uptime. Kept for older clients. */
  engine_uptime_s: z.number().nullable(),
  engine_version: z.string().nullable(),
});
export type CurrentReading = z.infer<typeof CurrentReading>;

export const AdminHardwareResponse = z.object({
  window: z.enum(HARDWARE_WINDOWS),
  from: iso,
  to: iso,
  bucket_ms: z.number(),
  time_zone: z.string(),
  /** Request points that start before this many days ago are null. */
  requests_kept_days: z.number(),
  service_started_at: iso,
  current: CurrentReading.nullable(),
  failing_since: iso.nullable(),
  series: z.object({
    gpu_util_pct: MinMax,
    vram_used_mib: MinMax,
    gpu_temp_c: MinMax,
    gpu_power_w: MinMax,
    tokens_per_s: Points,
    ttft_ms: Points,
    requests: Points,
    errors: Points,
  }),
  /** The newest known total in the window. */
  vram_total_mib: z.number().nullable(),
  /** Most frequent first. The counts add up to the error points. */
  errors_by_code: z.array(z.object({ code: z.string(), count: z.number() })),
  outages: z.array(z.object({ kind: z.enum(["service", "model"]), started_at: iso, ended_at: iso.nullable() })),
});
export type AdminHardwareResponse = z.infer<typeof AdminHardwareResponse>;

/** Why a backup failed. `backup_runs.error` holds the same codes. */
const BackupError = z.enum(["snapshot_failed", "check_failed", "destination_unavailable", "encrypt_failed"]);
export type BackupError = z.infer<typeof BackupError>;

/** The nightly backups (PA-323). `overdue`: no run has succeeded for 36 hours, and none has failed since. */
const AdminBackupState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_set_up") }),
  z.object({ state: z.literal("pending") }),
  z.object({ state: z.literal("ok"), at: iso, file: z.string() }),
  z.object({ state: z.literal("failing"), since: iso, error: z.enum([...BackupError.options, "overdue"]), last_ok_at: iso.nullable() }),
]);
export type AdminBackupState = z.infer<typeof AdminBackupState>;

/** POST /api/admin/backup/run, answered when the run ends. */
export const RunBackupResponse = z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), file: z.string() }), z.object({ ok: z.literal(false), error: BackupError })]);
export type RunBackupResponse = z.infer<typeof RunBackupResponse>;

/** GET /api/admin/system (PA-211). */
export const AdminSystemResponse = z.object({
  now: iso,
  time_zone: z.string(),
  versions: z.object({
    service: z.string(),
    schema: z.number(),
    bun: z.string(),
    /** From the newest reading that named it, or null before the first. */
    engine: z.string().nullable(),
    /** Whether a newer reading named no version, as Basalt's does while only its engine is stopped (O-8). An older service sends none. */
    engine_from_last_reading: z.boolean().default(false),
    model: z.string(),
    upstream_model: z.string(),
    client_min: z.string().nullable(),
    client_recommended: z.string().nullable(),
  }),
  health: z.object({
    service_started_at: iso,
    model_available: z.boolean(),
    model_down_since: iso.nullable(),
    maintenance: z.boolean(),
    engine_read_at: iso.nullable(),
    engine_failing_since: iso.nullable(),
  }),
  /** The watchdog's last run since the service started. Null when it is not set up. An older service sends none. */
  watchdog: z.object({ last_run_at: iso.nullable(), warn: z.boolean() }).nullable().optional(),
  /** The disk of the data folder, or null when the service could not read it. `used_pct` is a whole number, cut and not rounded. */
  disk: z.object({ free_bytes: z.number(), total_bytes: z.number(), used_pct: z.number(), warn: z.boolean() }).nullable(),
  database_bytes: z.number(),
  /** Not set up before Q-04 (PA-212). */
  certificate: z.object({ state: z.literal("not_set_up") }),
  backup: AdminBackupState,
  security_events: z.object({ last_24h: z.number(), last_30d: z.number() }),
});
export type AdminSystemResponse = z.infer<typeof AdminSystemResponse>;

/** An alert of the service (PA-328). `text` is a full sentence in lab time, without personal data. */
const Alert = z.object({
  id: z.number().int(),
  kind: z.string(),
  text: z.string(),
  raised_at: iso,
  cleared_at: iso.nullable(),
  acknowledged_at: iso.nullable(),
  /** The admin's name today. */
  acknowledged_by: z.string().nullable(),
});
export type Alert = z.infer<typeof Alert>;

/** GET /api/admin/alerts: the open ones, then those cleared in the last 30 days, newest first and at most 50 in all. */
export const AlertListResponse = z.object({ alerts: z.array(Alert) });
export type AlertListResponse = z.infer<typeof AlertListResponse>;

/** POST /api/admin/alerts/ack. Ids of alerts that are cleared, read or unknown are left out. */
export const AckAlertsRequest = z.object({ ids: z.array(z.number().int().min(1)).min(1).max(50) });
export type AckAlertsRequest = z.infer<typeof AckAlertsRequest>;
export const AckAlertsResponse = z.object({ acknowledged: z.number().int() });
export type AckAlertsResponse = z.infer<typeof AckAlertsResponse>;
