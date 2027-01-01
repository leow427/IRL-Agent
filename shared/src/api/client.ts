import { z } from "zod";
import { AccountInfo, DeviceInfo } from "./device";
import { ProfileResponse } from "./profile";
import { ProjectInfo } from "./projects";
import { ReportInfo } from "./reports";
import { BookingInfo, BookingRules, Card } from "./sharing";

/** PA-12: the client's version, on every request to the service. */
export const CLIENT_VERSION_HEADER = "X-IRL-Client-Version";

/**
 * `client`: the version settings, so the client can ask for an update (PA-79). `support_contact`: whom to ask about a
 * problem, null when the lab has named nobody or the service is older than the setting.
 */
export const MeResponse = z.object({
  user: AccountInfo,
  device: DeviceInfo,
  client: z.object({ minimum_version: z.string().nullable(), recommended_version: z.string().nullable() }),
  support_contact: z.string().nullable().default(null),
});
export type MeResponse = z.infer<typeof MeResponse>;

export const DeviceListResponse = z.object({ devices: z.array(DeviceInfo.extend({ current: z.boolean() })) });
export type DeviceListResponse = z.infer<typeof DeviceListResponse>;

export const RequireCodeRequest = z.object({ enabled: z.boolean() });
export type RequireCodeRequest = z.infer<typeof RequireCodeRequest>;

export const RequireCodeResponse = z.object({ require_code: AccountInfo.shape.require_code });
export type RequireCodeResponse = z.infer<typeof RequireCodeResponse>;

/** The code is shown once; only its hash is stored (section 5.3). */
export const CodeResponse = z.object({ code: z.string(), expires_at: z.iso.datetime() });
export type CodeResponse = z.infer<typeof CodeResponse>;

export const DeviceNoticesResponse = z.object({ notices: z.array(DeviceInfo) });
export type DeviceNoticesResponse = z.infer<typeof DeviceNoticesResponse>;

/** `through` is the newest `enrolled_at` the client has shown. */
export const AckNoticesRequest = z.object({ through: z.iso.datetime() });
export type AckNoticesRequest = z.infer<typeof AckNoticesRequest>;

/** The section 4.3 states plus maintenance. */
export const Phase = z.enum(["free", "walk_up", "booked", "offered", "reserved", "handover", "maintenance"]);
export type Phase = z.infer<typeof Phase>;

const TurnKind = z.enum(["walk_up", "booked"]);
const Person = z.object({ display_name: z.string() });
const time = z.iso.datetime();

/**
 * S-19 and section 4.6: what every signed-in person sees, plus the caller's own turn, cards and place. Names only: no
 * other person's identity. Deadlines that pause (S-22) are null while the timers are paused.
 */
export const StatusResponse = z.object({
  machine: z.object({
    /** Whether a turn is open (Phase 1). */
    state: z.enum(["free", "held"]),
    held_by_you: z.boolean(),
    holder: Person.nullable(),
    turn: z.object({ kind: TurnKind, started_at: time }).nullable(),
    phase: Phase,
    /** S-27, PA-431: the machine has been free with nobody waiting for 5 minutes, so a paused agent may take it. */
    agents_may_resume: z.boolean().optional(),
    /**
     * S-21: how many people can use the machine at once, and everyone whose turn is open, the longest first. With more than
     * one seat, the other fields of `machine` describe one of them: the caller's own, one that is free or kept for the
     * caller, the one they wait for, or else the one expected to be free first. A service before the seats sends neither.
     */
    capacity: z.number().int().optional(),
    holders: z
      .array(z.object({ display_name: z.string(), you: z.boolean(), kind: TurnKind, started_at: time, free_at: time.nullable(), free_at_may_move: z.boolean() }))
      .optional(),
    /** PA-45: when the current hold is expected to end, not when the caller gets the machine. */
    free_at: time.nullable(),
    free_at_may_move: z.boolean(),
    handover_until: time.nullable(),
    offer: z.object({ to_you: z.boolean(), display_name: z.string(), expires_at: time.nullable() }).nullable(),
    reserved: z
      .object({ booking_id: z.number().int(), owner: Person, yours: z.boolean(), no_show_at: time.nullable(), end_at: time })
      .nullable(),
  }),
  model: z.object({ name: z.string(), available: z.boolean() }),
  timers_paused: z.boolean(),
  maintenance: z.object({ mode: z.boolean(), block: z.object({ id: z.number().int(), start_at: time, end_at: time }).nullable() }),
  /** Only when the caller holds the machine. */
  your_turn: z
    .object({ kind: TurnKind, ends_at: time.nullable(), limit_at: time.nullable(), quiet_release_at: time.nullable(), still_here: z.boolean() })
    .nullable(),
  /** The caller's cards showing now. */
  cards: z.array(Card),
  queue: z.object({
    entries: z.array(z.object({ position: z.number().int(), display_name: z.string(), you: z.boolean(), offered: z.boolean() })),
    your_position: z.number().int().nullable(),
  }),
  next_booking: z.object({ id: z.number().int(), owner: Person, yours: z.boolean(), start_at: time, end_at: time }).nullable(),
  your_last_turn: z.object({ kind: TurnKind, ended_at: time, reason: z.string() }).nullable(),
  time_zone: z.string(),
  now: time,
  rules: BookingRules,
  /** The open, unread alerts for an admin, and null for staff. A service older than 0.5.0 sends none (PA-339). */
  alerts: z.number().int().nullable().default(null),
});
export type StatusResponse = z.infer<typeof StatusResponse>;

/** GET /api/client/notice: the two texts of section 9.4, from settings (PA-80). */
export const NoticeResponse = z.object({ notice: z.string(), usage_rules: z.string() });
export type NoticeResponse = z.infer<typeof NoticeResponse>;

/**
 * POST /api/client/release (S-05). `turn_started_at` is the start of the turn to end, as the status gives it: another turn
 * of the caller's is refused with `turn_not_current`. A client before it sends no body, which ends the turn there is, and a
 * service before it reads none.
 */
export const ReleaseRequest = z.object({ turn_started_at: z.iso.datetime().optional() }).default({});
export type ReleaseRequest = z.infer<typeof ReleaseRequest>;

export const ReleaseResponse = z.object({ released: z.boolean() });
export type ReleaseResponse = z.infer<typeof ReleaseResponse>;

/**
 * GET /api/client/usage: what the service holds about the caller (sections 11.4 and 12.3). The student ID hash itself
 * is returned by no API (OQ-3); `student_id_stored` says only whether one is held. `profile` is the profile file (PA-81).
 */
export const UsageResponse = z.object({
  account: AccountInfo.extend({ created_at: z.iso.datetime(), student_id_stored: z.boolean() }),
  devices: z.array(DeviceInfo),
  /** The browsers signed in to the booking page (D-62). A service from before it sends none. */
  browsers: z.number().int().default(0),
  daily: z.array(
    z.object({
      day: z.string(),
      request_count: z.number(),
      refused_count: z.number(),
      error_count: z.number(),
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      busy_ms: z.number(),
    }),
  ),
  turns: z.array(
    z.object({
      kind: z.string(),
      started_at: z.iso.datetime(),
      ended_at: z.iso.datetime().nullable(),
      end_reason: z.string().nullable(),
      /** Most machine time first. A null `project_id` is the requests without a project (PA-228). */
      projects: z.array(z.object({ project_id: z.number().int().nullable(), request_count: z.number(), busy_ms: z.number() })),
    }),
  ),
  requests: z.array(
    z.object({
      started_at: z.iso.datetime(),
      duration_ms: z.number(),
      ttft_ms: z.number().nullable(),
      prompt_tokens: z.number().nullable(),
      completion_tokens: z.number().nullable(),
      stream: z.boolean(),
      outcome: z.string(),
      error_code: z.string().nullable(),
      client_version: z.string().nullable(),
      project_id: z.number().int().nullable(),
      /** Null for a request from before the service recorded machine time. */
      busy_ms: z.number().nullable(),
    }),
  ),
  /** Every retained booking of the caller's (PA-50). */
  bookings: z.array(BookingInfo),
  /** The caller's problem reports (D-66), newest first. A service from before them sends none. */
  reports: z.array(ReportInfo).default([]),
  profile: ProfileResponse,
  /** Every project the caller's records name, archived ones included, so each record keeps its name (PA-83). */
  projects: z.array(ProjectInfo),
  /** Per-project daily totals, kept as long as the daily totals (PA-83). */
  daily_projects: z.array(
    z.object({
      day: z.string(),
      project_id: z.number().int(),
      request_count: z.number(),
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      busy_ms: z.number(),
    }),
  ),
});
export type UsageResponse = z.infer<typeof UsageResponse>;
