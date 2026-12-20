import {
  AckAlertsResponse,
  AdminBookingListResponse,
  AdminBookingResponse,
  AdminCurrentTurnResponse,
  AdminDeviceListResponse,
  AdminEndTurnResponse,
  AdminHardwareResponse,
  AdminSystemResponse,
  AdminUsageResponse,
  AdminUserListResponse,
  AdminUserResponse,
  AdminViewersResponse,
  AlertListResponse,
  AuditListResponse,
  AuditVerifyResponse,
  BookingResponse,
  CalendarResponse,
  CodeResponse,
  CreateBlockResponse,
  DeviceListResponse,
  DeviceNoticesResponse,
  EnrollResponse,
  ErrorBody,
  HereResponse,
  MaintenanceResponse,
  MeResponse,
  NoticeResponse,
  OwnBookingsResponse,
  ProfileResponse,
  ProjectListResponse,
  ProjectResponse,
  QueueJoinResponse,
  QueueLeaveResponse,
  ReleaseResponse,
  RunBackupResponse,
  RequireCodeResponse,
  SecurityEventListResponse,
  SettingsResponse,
  StatusResponse,
  StillHereResponse,
  UsageResponse,
  ViewerLinkResponse,
  type AckAlertsRequest,
  type AckNoticesRequest,
  type AdminBookingListQuery,
  type AuditListQuery,
  type CalendarQuery,
  type CreateBlockRequest,
  type CreateBookingRequest,
  type CreateProjectRequest,
  type CreateUserRequest,
  type CreateViewerRequest,
  type EnrollRequest,
  type ErrorCode,
  type ExtendBookingRequest,
  type HardwareWindow,
  type PutProfileRequest,
  type UpdateProjectRequest,
  type UpdateUserRequest,
  type UsageDays,
} from "@irl/shared";
import { z } from "zod";
import type { Clock } from "./clock";

const CLIENT_VERSION_HEADER = "X-IRL-Client-Version";
const DEFAULT_TIMEOUT_MS = 15_000;
/** PA-339: a backup answers when it ends, and the service gives one 4 minutes. Bun itself ends a silent request after 5. */
const BACKUP_TIMEOUT_MS = 270_000;

/** GET /v1/models: the one model the service publishes, with its limits (PA-14). */
const ModelsResponse = z.object({
  data: z.array(z.object({ id: z.string(), limits: z.object({ context: z.number().int(), output: z.number().int() }) })).min(1),
});

export interface IrlApiOptions {
  baseUrl: URL;
  clientVersion: string;
  fetch: (req: Request) => Promise<Response>;
  key: () => Promise<string | null>;
  clock: Clock;
  timeoutMs?: number;
}

export class IrlApiError extends Error {
  constructor(
    readonly code: ErrorCode | "network" | "invalid_response",
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "IrlApiError";
  }
}

const networkError = () => new IrlApiError("network", "The IRL service cannot be reached.", 0);
const invalidResponse = (status: number) => new IrlApiError("invalid_response", "The IRL service sent a reply the client cannot read.", status);

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => {
    throw networkError();
  });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidResponse(res.status);
  }
}

export type IrlApi = ReturnType<typeof createIrlApi>;

/** A typed client for every IRL route the plugin uses, each reply checked against its shared schema. */
export function createIrlApi(o: IrlApiOptions) {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(method: string, path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    const headers = new Headers({ [CLIENT_VERSION_HEADER]: o.clientVersion });
    const key = await o.key();
    if (key !== null) headers.set("authorization", `Bearer ${key}`);
    if (body !== undefined) headers.set("content-type", "application/json");
    const req = new Request(new URL(path, o.baseUrl), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
    let res: Response;
    try {
      res = await o.fetch(req);
    } catch {
      throw networkError();
    }
    if (res.ok) return res;
    const parsed = ErrorBody.safeParse(await readJson(res));
    if (!parsed.success) throw invalidResponse(res.status);
    const { code, message, details } = parsed.data.error;
    throw new IrlApiError(code, message, res.status, details);
  }

  /** Runs `work` under the timeout on the injected clock. On expiry the request is aborted and the call fails. */
  async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal, limitMs = timeoutMs): Promise<T> {
    const ac = new AbortController();
    const signal = outer ? AbortSignal.any([outer, ac.signal]) : ac.signal;
    let timer = 0;
    const expired = new Promise<never>((_, reject) => {
      timer = o.clock.setTimeout(() => {
        ac.abort();
        reject(networkError());
      }, limitMs);
    });
    try {
      return await Promise.race([work(signal), expired]);
    } finally {
      o.clock.clearTimeout(timer);
    }
  }

  function call<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown, limitMs?: number): Promise<T> {
    return withTimeout(async (signal) => {
      const res = await request(method, path, body, signal);
      const parsed = schema.safeParse(await readJson(res));
      if (!parsed.success) throw invalidResponse(res.status);
      return parsed.data;
    }, undefined, limitMs);
  }

  /** A route that answers 204 No Content. */
  const callEmpty = (method: string, path: string, body?: unknown): Promise<void> =>
    withTimeout(async (signal) => {
      await request(method, path, body, signal);
    });

  const query = (q: CalendarQuery | AdminBookingListQuery | Partial<AuditListQuery> = {}) => {
    const params = new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])));
    return params.size ? `?${params}` : "";
  };

  return {
    enroll: (body: EnrollRequest) => call(EnrollResponse, "POST", "/api/device/enroll", body),
    me: () => call(MeResponse, "GET", "/api/client/me"),
    status: () => call(StatusResponse, "GET", "/api/client/status"),
    models: async () => {
      const { data } = await call(ModelsResponse, "GET", "/v1/models");
      const m = data[0]!;
      return { id: m.id, context: m.limits.context, output: m.limits.output };
    },
    notice: () => call(NoticeResponse, "GET", "/api/client/notice"),
    joinQueue: () => call(QueueJoinResponse, "POST", "/api/client/queue"),
    leaveQueue: () => call(QueueLeaveResponse, "DELETE", "/api/client/queue"),
    here: () => call(HereResponse, "POST", "/api/client/here"),
    stillHere: () => call(StillHereResponse, "POST", "/api/client/still-here"),
    release: () => call(ReleaseResponse, "POST", "/api/client/release"),
    calendar: (q?: CalendarQuery) => call(CalendarResponse, "GET", `/api/client/calendar${query(q)}`),
    ownBookings: () => call(OwnBookingsResponse, "GET", "/api/client/bookings"),
    book: (body: CreateBookingRequest) => call(BookingResponse, "POST", "/api/client/bookings", body),
    extend: (id: number, body: ExtendBookingRequest) => call(BookingResponse, "POST", `/api/client/bookings/${id}/extend`, body),
    cancelBooking: (id: number) => callEmpty("DELETE", `/api/client/bookings/${id}`),
    usage: () => call(UsageResponse, "GET", "/api/client/usage"),
    devices: () => call(DeviceListResponse, "GET", "/api/client/devices"),
    removeDevice: (id: number) => callEmpty("DELETE", `/api/client/devices/${id}`),
    setRequireCode: (enabled: boolean) => call(RequireCodeResponse, "PUT", "/api/client/require-code", { enabled }),
    issueCode: () => call(CodeResponse, "POST", "/api/client/codes"),
    deviceNotices: () => call(DeviceNoticesResponse, "GET", "/api/client/device-notices"),
    ackDeviceNotices: (through: AckNoticesRequest["through"]) => callEmpty("POST", "/api/client/device-notices/ack", { through }),
    profile: () => call(ProfileResponse, "GET", "/api/client/profile"),
    putProfile: (body: PutProfileRequest) => call(ProfileResponse, "PUT", "/api/client/profile", body),
    projects: () => call(ProjectListResponse, "GET", "/api/client/projects"),
    adminProjects: () => call(ProjectListResponse, "GET", "/api/admin/projects"),
    adminCreateProject: (body: CreateProjectRequest) => call(ProjectResponse, "POST", "/api/admin/projects", body),
    adminUpdateProject: (id: number, body: UpdateProjectRequest) => call(ProjectResponse, "PATCH", `/api/admin/projects/${id}`, body),
    adminUsers: () => call(AdminUserListResponse, "GET", "/api/admin/users"),
    adminCreateUser: (body: CreateUserRequest) => call(AdminUserResponse, "POST", "/api/admin/users", body),
    adminUpdateUser: (id: number, body: UpdateUserRequest) => call(AdminUserResponse, "PATCH", `/api/admin/users/${id}`, body),
    adminDisableUser: (id: number) => call(AdminUserResponse, "POST", `/api/admin/users/${id}/disable`),
    adminIssueCode: (id: number) => call(CodeResponse, "POST", `/api/admin/users/${id}/codes`),
    adminProfile: (id: number) => call(ProfileResponse, "GET", `/api/admin/users/${id}/profile`),
    adminPutProfile: (id: number, body: string, baseDigest: string) => call(ProfileResponse, "PUT", `/api/admin/users/${id}/profile`, { body, base_digest: baseDigest }),
    adminDevices: () => call(AdminDeviceListResponse, "GET", "/api/admin/devices"),
    adminRemoveDevice: (id: number) => callEmpty("DELETE", `/api/admin/devices/${id}`),
    adminAudit: (q: Partial<AuditListQuery>) => call(AuditListResponse, "GET", `/api/admin/audit${query(q)}`),
    adminVerifyAudit: () => call(AuditVerifyResponse, "GET", "/api/admin/audit/verify"),
    adminUsage: (days: UsageDays) => call(AdminUsageResponse, "GET", `/api/admin/usage?days=${days}`),
    adminHardware: (window: HardwareWindow) => call(AdminHardwareResponse, "GET", `/api/admin/hardware?window=${window}`),
    adminSystem: () => call(AdminSystemResponse, "GET", "/api/admin/system"),
    adminRunBackup: () => call(RunBackupResponse, "POST", "/api/admin/backup/run", undefined, BACKUP_TIMEOUT_MS),
    adminSecurityEvents: (limit: number) => call(SecurityEventListResponse, "GET", `/api/admin/security-events?limit=${limit}`),
    adminAlerts: () => call(AlertListResponse, "GET", "/api/admin/alerts"),
    adminAckAlerts: (ids: AckAlertsRequest["ids"]) => call(AckAlertsResponse, "POST", "/api/admin/alerts/ack", { ids }),
    adminSettings: () => call(SettingsResponse, "GET", "/api/admin/settings"),
    adminSetSetting: (key: string, value: unknown) => call(SettingsResponse, "PUT", `/api/admin/settings/${encodeURIComponent(key)}`, { value }),
    adminBookings: (from: string, to: string) => call(AdminBookingListResponse, "GET", `/api/admin/bookings${query({ from, to })}`),
    adminCancelBooking: (id: number) => call(AdminBookingResponse, "POST", `/api/admin/bookings/${id}/cancel`),
    adminCurrentTurn: () => call(AdminCurrentTurnResponse, "GET", "/api/admin/turn"),
    adminEndTurn: (turnId: number) => call(AdminEndTurnResponse, "POST", "/api/admin/turn/end", { turn_id: turnId }),
    adminMaintenance: () => call(MaintenanceResponse, "GET", "/api/admin/maintenance"),
    adminSetMaintenanceMode: (on: boolean) => call(MaintenanceResponse, "PUT", "/api/admin/maintenance/mode", { on }),
    adminAddBlock: (startAt: CreateBlockRequest["start_at"], endAt: string) => call(CreateBlockResponse, "POST", "/api/admin/maintenance/blocks", { start_at: startAt, end_at: endAt }),
    adminRemoveBlock: (id: number) => callEmpty("DELETE", `/api/admin/maintenance/blocks/${id}`),
    adminViewers: () => call(AdminViewersResponse, "GET", "/api/admin/viewers"),
    adminCreateViewer: (body: CreateViewerRequest) => call(ViewerLinkResponse, "POST", "/api/admin/viewers", body),
    adminIssueViewerLink: (id: number) => call(ViewerLinkResponse, "POST", `/api/admin/viewers/${id}/link`),
    adminRemoveViewer: (id: number) => callEmpty("DELETE", `/api/admin/viewers/${id}`),
    /** The live status stream. The timeout covers the response headers only, and the caller watches the open stream. */
    eventsResponse: (signal: AbortSignal) => withTimeout((s) => request("GET", "/api/client/events", undefined, s), signal),
  };
}
