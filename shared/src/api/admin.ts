import { z } from "zod";
import { AccountInfo, DeviceInfo } from "./device";
import { BookingInfo } from "./sharing";

const Role = z.enum(["staff", "admin"]);
export const DisplayName = z.string().trim().min(1).max(80);
const Limit = z.coerce.number().int().min(1).max(500).default(100);

export const AdminUser = z.object({
  id: z.number(),
  display_name: z.string(),
  role: Role,
  status: z.enum(["active", "disabled"]),
  require_code: AccountInfo.shape.require_code,
  created_at: z.iso.datetime(),
  disabled_at: z.iso.datetime().nullable(),
  device_count: z.number(),
});
export type AdminUser = z.infer<typeof AdminUser>;

export const AdminUserListResponse = z.object({ users: z.array(AdminUser) });
export type AdminUserListResponse = z.infer<typeof AdminUserListResponse>;

/** Returned by create, update and disable. */
export const AdminUserResponse = z.object({ user: AdminUser });
export type AdminUserResponse = z.infer<typeof AdminUserResponse>;

/** The student ID travels only in this body (section 5.2); the service checks its format. */
export const CreateUserRequest = z.object({ display_name: DisplayName, student_id: z.string().min(1).max(32), role: Role });
export type CreateUserRequest = z.infer<typeof CreateUserRequest>;

/**
 * PA-437: a `student_id` replaces the stored one, and is in no reply. Of any length here, so that the service always
 * answers a malformed one with a message of its own. A service from before it refuses it with the general message.
 */
export const UpdateUserRequest = z
  .object({ display_name: DisplayName.optional(), role: Role.optional(), student_id: z.string().optional() })
  .refine((u) => u.display_name !== undefined || u.role !== undefined || u.student_id !== undefined);
export type UpdateUserRequest = z.infer<typeof UpdateUserRequest>;

export const AdminDevice = DeviceInfo.extend({ user_id: z.number(), user_display_name: z.string() });
export type AdminDevice = z.infer<typeof AdminDevice>;

/** `now` is the service's time, which a first-day limit is measured against. */
export const AdminDeviceListResponse = z.object({ devices: z.array(AdminDevice), now: z.iso.datetime() });
export type AdminDeviceListResponse = z.infer<typeof AdminDeviceListResponse>;

/** Every action the audit log records. */
export const AUDIT_ACTIONS = [
  "setup.admin_created",
  "setup.code_issued",
  "setup.roster_imported",
  "user.created",
  "user.updated",
  "user.student_id_changed",
  "user.disabled",
  "code.issued",
  "device.enrolled",
  "device.removed",
  "require_code.changed",
  "setting.changed",
  "audit.checkpoint",
  "booking.cancelled",
  "turn.ended",
  "maintenance.mode_changed",
  "maintenance.block_created",
  "maintenance.block_removed",
  "profile.changed",
  "project.created",
  "project.updated",
  "viewer.created",
  "viewer.link_issued",
  "viewer.link_used",
  "viewer.removed",
  "report.done",
  "report.reopened",
  "report.deleted",
  "browser.signed_in",
  "browser.signed_out",
  "backup.requested",
  "database.restored",
  "alert.acknowledged",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const SECURITY_EVENT_TYPES = ["enroll_no_match", "enroll_bad_code", "enroll_code_missing", "enroll_rate_limited", "browser_no_match", "browser_code_missing"] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

/** `after_id` pages the order `asc`, and `before_id` the order `desc`. An `action` ending in `.` names a group. */
export const AuditListQuery = z
  .object({
    after_id: z.coerce.number().int().min(0).optional(),
    before_id: z.coerce.number().int().min(1).optional(),
    order: z.enum(["asc", "desc"]).default("asc"),
    action: z.string().regex(/^[a-z_]+\.([a-z_]+)?$/).optional(),
    user_id: z.coerce.number().int().min(1).optional(),
    limit: Limit,
  })
  .refine((q) => (q.order === "asc" ? q.before_id : q.after_id) === undefined);
export type AuditListQuery = z.infer<typeof AuditListQuery>;

export const AuditEntry = z.object({
  id: z.number(),
  at: z.iso.datetime(),
  actor_kind: z.string(),
  actor_user_id: z.number().nullable(),
  actor_device_id: z.number().nullable(),
  action: z.string(),
  target_kind: z.string().nullable(),
  target_id: z.string().nullable(),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  prev_hash: z.string(),
  hash: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

/** The cursor of the order asked for is the next page's, or null on the last page. The other cursor is null. */
export const AuditListResponse = z.object({ entries: z.array(AuditEntry), next_after_id: z.number().nullable(), next_before_id: z.number().nullable() });
export type AuditListResponse = z.infer<typeof AuditListResponse>;

export const AuditVerifyResponse = z.object({ ok: z.boolean(), checked: z.number().optional(), broken_at_id: z.number().optional() });
export type AuditVerifyResponse = z.infer<typeof AuditVerifyResponse>;

export const SecurityEventListQuery = z.object({ limit: Limit });
export type SecurityEventListQuery = z.infer<typeof SecurityEventListQuery>;

export const SecurityEventListResponse = z.object({
  events: z.array(
    z.object({ id: z.number(), at: z.iso.datetime(), type: z.string(), user_id: z.number().nullable(), details: z.record(z.string(), z.unknown()) }),
  ),
});
export type SecurityEventListResponse = z.infer<typeof SecurityEventListResponse>;

/** A setting in words, with its value, its default and the JSON Schema of what it can be (PA-215). */
export const SettingInfo = z.object({
  key: z.string(),
  group: z.string(),
  label: z.string(),
  unit: z.string().nullable(),
  value: z.unknown(),
  default: z.unknown(),
  schema: z.record(z.string(), z.unknown()),
});
export type SettingInfo = z.infer<typeof SettingInfo>;

/** The values by key, and the same settings in the order of the Settings screen. */
export const SettingsResponse = z.object({ settings: z.record(z.string(), z.unknown()), catalog: z.array(SettingInfo) });
export type SettingsResponse = z.infer<typeof SettingsResponse>;

export const SetSettingRequest = z.object({ value: z.unknown() });
export type SetSettingRequest = z.infer<typeof SetSettingRequest>;

/** A booking with its owner and the time it is charged (S-15, PA-25). */
export const AdminBooking = BookingInfo.extend({ owner_user_id: z.number().int(), charged_ms: z.number() });
export type AdminBooking = z.infer<typeof AdminBooking>;

/** GET /api/admin/bookings: every booking overlapping [from, to), in every state; the span is at most 31 days. */
export const AdminBookingListQuery = z.object({ from: z.iso.datetime(), to: z.iso.datetime() });
export type AdminBookingListQuery = z.infer<typeof AdminBookingListQuery>;

export const AdminBookingListResponse = z.object({ bookings: z.array(AdminBooking) });
export type AdminBookingListResponse = z.infer<typeof AdminBookingListResponse>;

/** POST /api/admin/bookings/:id/cancel. */
export const AdminBookingResponse = z.object({ booking: AdminBooking });
export type AdminBookingResponse = z.infer<typeof AdminBookingResponse>;

const OpenTurn = z.object({
  id: z.number().int(),
  holder_user_id: z.number().int(),
  holder_display_name: z.string(),
  kind: z.enum(["walk_up", "booked"]),
  started_at: z.iso.datetime(),
});

/**
 * GET /api/admin/turn: the open turns, the longest first, and the service's time and zone, which a status can be too old to
 * give. `turn` is the first of them, for a client that knows one turn. A service before the seats sends no `turns`.
 */
export const AdminCurrentTurnResponse = z.object({
  turn: OpenTurn.nullable(),
  turns: z.array(OpenTurn).optional(),
  now: z.iso.datetime(),
  time_zone: z.string(),
});
export type AdminCurrentTurnResponse = z.infer<typeof AdminCurrentTurnResponse>;

/** POST /api/admin/turn/end (S-20). */
export const AdminEndTurnRequest = z.object({ turn_id: z.number().int() });
export type AdminEndTurnRequest = z.infer<typeof AdminEndTurnRequest>;

export const AdminEndTurnResponse = z.object({
  turn: z.object({
    id: z.number().int(),
    holder_user_id: z.number().int(),
    kind: z.enum(["walk_up", "booked"]),
    started_at: z.iso.datetime(),
    ended_at: z.iso.datetime(),
    end_reason: z.string(),
  }),
});
export type AdminEndTurnResponse = z.infer<typeof AdminEndTurnResponse>;

export const MaintenanceBlock = z.object({ id: z.number().int(), start_at: z.iso.datetime(), end_at: z.iso.datetime(), removed_at: z.iso.datetime().nullable() });
export type MaintenanceBlock = z.infer<typeof MaintenanceBlock>;

/** GET /api/admin/maintenance and PUT /api/admin/maintenance/mode: the switch, and the blocks not yet over, removed ones included. */
export const MaintenanceResponse = z.object({ mode: z.boolean(), blocks: z.array(MaintenanceBlock) });
export type MaintenanceResponse = z.infer<typeof MaintenanceResponse>;

export const SetMaintenanceModeRequest = z.object({ on: z.boolean() });
export type SetMaintenanceModeRequest = z.infer<typeof SetMaintenanceModeRequest>;

/** POST /api/admin/maintenance/blocks: whole minutes, starting no earlier than the current minute (PA-41), which `now` means. */
export const CreateBlockRequest = z.object({ start_at: z.union([z.iso.datetime(), z.literal("now")]), end_at: z.iso.datetime() });
export type CreateBlockRequest = z.infer<typeof CreateBlockRequest>;

export const CreateBlockResponse = z.object({ block: MaintenanceBlock, cancelled_booking_ids: z.array(z.number().int()) });
export type CreateBlockResponse = z.infer<typeof CreateBlockResponse>;
