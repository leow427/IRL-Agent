import type { Section } from "./core/memory/notes";
import type { MemoryShown } from "./view/memory";
import type { DevicesShown } from "./view/devices";
import type { AcceptedProfile } from "./view/profile";
import type {
  AckAlertsResponse,
  AdminBookingListQuery,
  AdminBookingListResponse,
  AdminBookingResponse,
  AdminCurrentTurnResponse,
  AdminDeviceListResponse,
  AdminEndTurnResponse,
  AdminHardwareResponse,
  AdminReportsResponse,
  AdminSystemResponse,
  AdminUsageResponse,
  AdminUserListResponse,
  AdminUserResponse,
  AdminViewersResponse,
  AlertListResponse,
  AuditListQuery,
  AuditListResponse,
  AuditVerifyResponse,
  BookingResponse,
  BrowsersResponse,
  CalendarQuery,
  CalendarResponse,
  CodeResponse,
  CreateBlockRequest,
  CreateBlockResponse,
  CreateBookingRequest,
  CreateUserRequest,
  CreateViewerRequest,
  HardwareWindow,
  HereResponse,
  MaintenanceResponse,
  NoticeResponse,
  OwnBookingsResponse,
  ProfileResponse,
  ProjectListResponse,
  ProjectResponse,
  QueueJoinResponse,
  QueueLeaveResponse,
  ReleaseResponse,
  RequireCodeResponse,
  SignOutBrowsersResponse,
  RunBackupResponse,
  SecurityEventListResponse,
  SettingsResponse,
  StillHereResponse,
  UpdateUserRequest,
  Tolerant,
  UsageDays,
  UsageResponse,
  ViewerLinkResponse,
} from "@irl/shared";

/** A viewer's link, whole, on this client's own service address. It crosses here once, back to the dialog that shows it. */
type ViewerLink = Omit<ViewerLinkResponse, "path"> & { link: string };

/** Each operation as the service's types name it. */
type Ops = {
  /** S-18: join the queue for the paused requests (the Rejoin card). */
  rejoin: { input: Record<string, never>; output: Record<string, never> };
  /** S-25: answer the held requests as cancelled and leave the queue. */
  cancel_hold: { input: Record<string, never>; output: Record<string, never> };
  /** S-09: the still-there card's "I'm still here". */
  still_here: { input: Record<string, never>; output: StillHereResponse };
  /** S-05: the still-there card's "Release it now", and `/release`, which names the account it asked. Both name the turn by its start. */
  release: { input: { user_id?: number; turn_started_at?: string }; output: ReleaseResponse };
  /** S-14 and PA-35: "I'm here" starts the person's booking, or claims the machine offered to them. */
  here: { input: Record<string, never>; output: HereResponse };
  /** D-51: enrolls the laptop, or adopts a key another window stored. The key never crosses the RPC. */
  sign_in: { input: { student_id: string; code?: string }; output: { display_name: string; first_device: boolean } };
  /**
   * D-16: the notice and the usage rules. `asking` marks the read of the notice dialog, whose answer says whether the
   * notice is still due, since another window may have confirmed it.
   */
  notice: { input: { asking?: boolean }; output: NoticeResponse & { due?: boolean } };
  /** PA-238: OK on the dialog that showed this `notice` text. */
  notice_seen: { input: { user_id: number; notice: string }; output: Record<string, never> };
  /** "It was me" on the device notice card: acknowledges the device it names, the oldest notice (PA-111). */
  ack_device_notices: { input: Record<string, never>; output: Record<string, never> };
  /**
   * `/profile`: the accepted copy, which the agent receives, and the service's, null when it cannot be reached. `asking`
   * marks the read of the question about a changed profile.
   */
  profile: { input: { asking?: boolean }; output: { accepted: AcceptedProfile | null; current: ProfileResponse | null } };
  /** PA-81 and PA-82: saves an edit from the shown copy's digest, and accepts it at once. */
  save_profile: { input: { body: string; base_digest?: string }; output: ProfileResponse };
  /** Section 9.7: "Use the new profile" for the profile with this digest. */
  accept_profile: { input: { digest: string }; output: Record<string, never> };
  /** The active projects, for the project picker. */
  projects: { input: Record<string, never>; output: ProjectListResponse };
  /** Section 11.4: the folder's answer, a project or null for "Not an IRL project". */
  set_project: { input: { directory: string; project_id: number | null }; output: Record<string, never> };
  /** `/memory`: the signed-in account's notes and switch. Each change below names the account the screen showed. */
  memory: { input: Record<string, never>; output: MemoryShown };
  /** Replaces a note. A project note names its folder. */
  memory_edit: { input: { user_id: number; section: Section; folder?: string; old: string; note: string }; output: Record<string, never> };
  memory_delete: { input: { user_id: number; section: Section; folder?: string; note: string }; output: Record<string, never> };
  memory_clear_project: { input: { user_id: number; folder: string }; output: Record<string, never> };
  /** Removes the account's notes file. */
  memory_forget: { input: { user_id: number }; output: Record<string, never> };
  /** Turns memory on or off for the account, in every window (PA-91). */
  memory_toggle: { input: { user_id: number; enabled: boolean }; output: Record<string, never> };
  /** S-19: everyone's bookings and the maintenance blocks, for the signed-in account. Each change below names the account the screen showed. */
  calendar: { input: CalendarQuery; output: CalendarResponse };
  /** The signed-in account's bookings and its cap use per day. */
  own_bookings: { input: Record<string, never>; output: OwnBookingsResponse };
  book: { input: CreateBookingRequest & { user_id: number }; output: BookingResponse };
  /** S-06. */
  extend: { input: { user_id: number; id: number; end_at: string }; output: BookingResponse };
  cancel_booking: { input: { user_id: number; id: number }; output: Record<string, never> };
  /** S-18: `/queue`'s join and leave. */
  join_queue: { input: { user_id: number }; output: QueueJoinResponse };
  leave_queue: { input: { user_id: number }; output: QueueLeaveResponse };
  /** `/records`: what the service holds about the signed-in account. Each change below names the account the screen showed. */
  usage: { input: Record<string, never>; output: UsageResponse };
  /** PA-96: writes `irl-usage-{date}.json` in `folder`, a full path, never over a file, and returns its path. */
  save_usage: { input: { user_id: number; folder: string }; output: { path: string } };
  /** `/report` (D-66): the details sent with a report, and whom the lab names for help. Nothing is sent. */
  report_details: { input: Record<string, never>; output: { details: string; contact: string | null } };
  /** Sends the text and the details as the person saw them. */
  send_report: { input: { user_id?: number; text: string; details: string }; output: Record<string, never> };
  /** `/devices`: the account's devices and its one-time code setting. */
  devices: { input: Record<string, never>; output: DevicesShown };
  remove_device: { input: { user_id: number; id: number }; output: Record<string, never> };
  set_require_code: { input: { user_id: number; enabled: boolean }; output: RequireCodeResponse };
  /** Section 5.3: a one-time code for a new laptop. */
  issue_code: { input: { user_id: number }; output: CodeResponse };
  /** `/browser` (D-62): where the booking page is, a code that signs in one browser, and signing them all out. */
  browsers: { input: Record<string, never>; output: BrowsersResponse };
  browser_code: { input: { user_id: number }; output: CodeResponse };
  sign_out_browsers: { input: { user_id: number }; output: SignOutBrowsersResponse };
  /** PA-85: the Projects screen of `/admin`, for an admin account only. */
  admin_projects: { input: Record<string, never>; output: ProjectListResponse };
  admin_create_project: { input: { user_id: number; name: string }; output: ProjectResponse };
  admin_update_project: { input: { user_id: number; id: number; name?: string; active?: boolean }; output: ProjectResponse };
  /** Section 10.2's admin screens, for an admin account only: `user_id` is the admin, and `id` what is changed. */
  admin_users: { input: Record<string, never>; output: AdminUserListResponse };
  /** The student ID crosses here once, and is kept nowhere (PA-219). */
  admin_create_user: { input: CreateUserRequest & { user_id: number }; output: AdminUserResponse };
  admin_update_user: { input: UpdateUserRequest & { user_id: number; id: number }; output: AdminUserResponse };
  admin_disable_user: { input: { user_id: number; id: number }; output: AdminUserResponse };
  /** Section 5.3: a one-time code for the person `id`, which crosses here once, back to the dialog that shows it. */
  admin_issue_code: { input: { user_id: number; id: number }; output: CodeResponse };
  admin_profile: { input: { id: number }; output: ProfileResponse };
  /** PA-221: refused with the reason `profile_changed` when `base_digest` is not the stored profile's. */
  admin_put_profile: { input: { user_id: number; id: number; body: string; base_digest: string }; output: ProfileResponse };
  /** Every device, and this client's own: null when the client is too old for the service to name it. */
  admin_devices: { input: Record<string, never>; output: AdminDeviceListResponse & { current_device_id: number | null } };
  /** `signed_out`: the device was this client's own, which is signed out when the operation answers. */
  admin_remove_device: { input: { user_id: number; id: number }; output: { signed_out: boolean } };
  /** A page of the audit log. `id` is the person filtered by. `labels` names the settings in words, by key, and the viewers, by `viewer:{id}`, and lacks those that cannot be read. */
  admin_audit: { input: Partial<Omit<AuditListQuery, "user_id">> & { id?: number }; output: AuditListResponse & { labels: Record<string, string> } };
  admin_verify_audit: { input: Record<string, never>; output: AuditVerifyResponse };
  /** The usage figures of the last `days` lab days (PA-206). */
  admin_usage: { input: { days: UsageDays }; output: AdminUsageResponse };
  /** The machine's readings, request timings and outages of the window ending now (PA-208). */
  admin_hardware: { input: { window: HardwareWindow }; output: AdminHardwareResponse };
  /** The versions, health, disk space and security event counts (PA-211). */
  admin_system: { input: Record<string, never>; output: AdminSystemResponse };
  /** Runs a backup and answers when it ends, which can take minutes (PA-323). */
  admin_run_backup: { input: { user_id: number }; output: RunBackupResponse };
  /** The newest security events, newest first. */
  admin_security_events: { input: { limit: number }; output: SecurityEventListResponse };
  /** The open alerts, then those cleared in the last 30 days (PA-330). */
  admin_alerts: { input: Record<string, never>; output: AlertListResponse };
  /** Marks the open, unread ones of `ids` as read by the admin. */
  admin_ack_alerts: { input: { user_id: number; ids: number[] }; output: AckAlertsResponse };
  /** Every setting, and this client's own version, which a minimum can be above. */
  admin_settings: { input: Record<string, never>; output: SettingsResponse & { client_version: string } };
  admin_set_setting: { input: { user_id: number; key: string; value: unknown }; output: SettingsResponse };
  /** Every booking that overlaps the time, in every state. */
  admin_bookings: { input: AdminBookingListQuery; output: AdminBookingListResponse };
  admin_cancel_booking: { input: { user_id: number; id: number }; output: AdminBookingResponse };
  /** The current turn, or null, with the service's time and zone. */
  admin_current_turn: { input: Record<string, never>; output: AdminCurrentTurnResponse };
  /** PA-213: refused when the turn is no longer the current one. */
  admin_end_turn: { input: { user_id: number; turn_id: number }; output: AdminEndTurnResponse };
  admin_maintenance: { input: Record<string, never>; output: MaintenanceResponse };
  admin_set_maintenance_mode: { input: { user_id: number; on: boolean }; output: MaintenanceResponse };
  /** A `start_at` of `now` is the service's own current minute. */
  admin_add_block: { input: CreateBlockRequest & { user_id: number }; output: CreateBlockResponse };
  admin_remove_block: { input: { user_id: number; id: number }; output: Record<string, never> };
  /** Who may open the managers' dashboard, and whether the staff notice is the default text (PA-237, PA-238). */
  admin_viewers: { input: Record<string, never>; output: AdminViewersResponse };
  admin_create_viewer: { input: CreateViewerRequest & { user_id: number }; output: ViewerLink };
  /** Ends the viewer's earlier unused link. */
  admin_issue_viewer_link: { input: { user_id: number; id: number }; output: ViewerLink };
  admin_remove_viewer: { input: { user_id: number; id: number }; output: Record<string, never> };
  /** The problem reports (D-66), the open ones first. */
  admin_reports: { input: Record<string, never>; output: AdminReportsResponse };
  admin_set_report: { input: { user_id: number; id: number; done: boolean }; output: Record<string, never> };
  admin_delete_report: { input: { user_id: number; id: number }; output: Record<string, never> };
};

/**
 * The input and output of every operation of the RPC method `call` (PA-88). The TUI part imports this with `import type`
 * only. An output holds the service's replies as the client reads them (PA-423).
 */
export type RpcOps = { [K in keyof Ops]: { input: Ops[K]["input"]; output: Tolerant<Ops[K]["output"]> } };

/** The result of the RPC method `call`. `details` are the service's own, such as the `reason` of a refusal. */
export type CallResult<O = Record<string, unknown>> = { ok: true; output: O } | { ok: false; code: string; message: string; details?: Record<string, unknown> };
