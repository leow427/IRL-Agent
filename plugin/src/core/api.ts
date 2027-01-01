import {
  AckAlertsResponse,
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
  AuditListResponse,
  AuditVerifyResponse,
  BookingResponse,
  BrowsersResponse,
  CalendarResponse,
  CodeResponse,
  CreateBlockResponse,
  CreateReportResponse,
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
  SignOutBrowsersResponse,
  SecurityEventListResponse,
  SettingsResponse,
  StatusResponse,
  StillHereResponse,
  UsageResponse,
  ViewerLinkResponse,
  CLIENT_VERSION_HEADER,
  tolerant,
  type AckAlertsRequest,
  type AckNoticesRequest,
  type AdminBookingListQuery,
  type AuditListQuery,
  type CalendarQuery,
  type CreateBlockRequest,
  type CreateBookingRequest,
  type CreateProjectRequest,
  type CreateReportRequest,
  type CreateUserRequest,
  type CreateViewerRequest,
  type EnrollRequest,
  type ErrorCode,
  type ExtendBookingRequest,
  type HardwareWindow,
  type PutProfileRequest,
  type Tolerant,
  type UpdateProjectRequest,
  type UpdateUserRequest,
  type UsageDays,
} from "@irl/shared";
import { z } from "zod";
import { MISMATCH } from "../view/greeting";
import type { Clock } from "./clock";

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
  /** Told of every request without a usable answer: the route without its numbers and its query, and a code (PA-408). */
  onFailure?: (operation: string, code: string) => void;
}

export class IrlApiError extends Error {
  constructor(
    /** The service's, "unknown" for one of a later release, or the client's own. */
    readonly code: ErrorCode | "unknown" | "network" | "certificate" | "invalid_response" | "version_mismatch",
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
    /** For the failure log: the system's or the proxy's code of a failure without an answer of the service. */
    readonly reason: string = code,
  ) {
    super(message);
    this.name = "IrlApiError";
  }
}

const networkError = (reason: string) =>
  new IrlApiError("network", "The lab service cannot be reached. Check that this laptop is on the makerspace Wi-Fi.", 0, undefined, reason);
const invalidResponse = (status: number) =>
  new IrlApiError("invalid_response", "The IRL service sent a reply the client cannot read.", status, undefined, `unreadable_${status}`);

/** PA-423: a reply of the service that not even a tolerant reader can read. The request itself may have been carried out. */
export const versionMismatch = (status: number) =>
  new IrlApiError("version_mismatch", `The answer of the lab service cannot be read. ${MISMATCH}`, status, undefined, `unreadable_${status}`);
/** Hono's answer for a route it does not have. Every other `not_found` of the service names what was not found. */
const NO_ROUTE = "Not found.";

/** The error for a request whose fetch threw. A refused certificate is named, every other failure is the connection's. */
export function connectionError(e: unknown): IrlApiError {
  const code = (e as { code?: unknown } | null)?.code;
  const reason = typeof code === "string" && /^\w{1,64}$/.test(code) ? code : "Error";
  if (!/CERT|LEAF_SIGNATURE/.test(reason)) return networkError(reason);
  const message = `The certificate of the lab service was not accepted (${reason}). Check the date and time on this laptop. If they are right, type /report to see whom to ask.`;
  return new IrlApiError("certificate", message, 0, undefined, reason);
}

/** Whether the client got no answer from the service itself. */
export const isUnreachable = (e: unknown): e is IrlApiError => e instanceof IrlApiError && (e.code === "network" || e.code === "certificate");

/** The error for a 502, 503 or 504 without the service's envelope: a reverse proxy answered for a service that is away. */
export async function proxyError(res: Response): Promise<IrlApiError | null> {
  if (res.status < 502 || res.status > 504) return null;
  const body = (await res.clone().json().catch(() => null)) as { error?: { code?: unknown } } | null;
  return typeof body?.error?.code === "string" ? null : networkError(`http_${res.status}`);
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text().catch((e) => {
    throw connectionError(e);
  });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidResponse(res.status);
  }
}

export type IrlApi = ReturnType<typeof createIrlApi>;

/** A typed client for every IRL route the plugin uses, each reply read by the tolerant reader of its shared schema. */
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
    } catch (e) {
      throw connectionError(e);
    }
    if (res.ok) return res;
    const away = await proxyError(res);
    if (away) throw away;
    const parsed = tolerant(ErrorBody).safeParse(await readJson(res));
    if (!parsed.success) throw invalidResponse(res.status);
    const { code, message, details } = parsed.data.error;
    if (code === "not_found" && message === NO_ROUTE)
      throw new IrlApiError(code, "The lab service does not know this request. It may be older than this client. Tell an admin. /report shows whom to ask.", res.status, details);
    throw new IrlApiError(code, message, res.status, details);
  }

  /** Sends one request under the timeout on the injected clock. On expiry the request is aborted and the call fails. */
  async function send<T>(method: string, path: string, body: unknown, read: (res: Response) => T | Promise<T>, outer?: AbortSignal, limitMs = timeoutMs): Promise<T> {
    const ac = new AbortController();
    const signal = outer ? AbortSignal.any([outer, ac.signal]) : ac.signal;
    let timer = 0;
    const expired = new Promise<never>((_, reject) => {
      timer = o.clock.setTimeout(() => {
        ac.abort();
        reject(networkError("timeout"));
      }, limitMs);
    });
    try {
      return await Promise.race([request(method, path, body, signal).then(read), expired]);
    } catch (e) {
      // A caller that closed its own request has no failure to report, and a refusal is an answer.
      if (e instanceof IrlApiError && (e.status === 0 || e.status >= 500 || e.code === "invalid_response" || e.code === "version_mismatch") && !outer?.aborted)
        o.onFailure?.(`${method} ${path.split("?")[0]!.replace(/\/\d+/g, "/:id")}`, e.reason);
      throw e;
    } finally {
      o.clock.clearTimeout(timer);
    }
  }

  /** A reply as this client reads it, and as the service sent it. */
  async function readReply<T>(schema: z.ZodType<T>, res: Response): Promise<{ reply: Tolerant<T>; sent: unknown }> {
    const sent = await readJson(res);
    const parsed = tolerant(schema).safeParse(sent);
    if (!parsed.success) throw versionMismatch(res.status);
    return { reply: parsed.data, sent };
  }

  function call<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown, limitMs?: number): Promise<Tolerant<T>> {
    return send(method, path, body, async (res) => (await readReply(schema, res)).reply, undefined, limitMs);
  }

  /** A route that answers 204 No Content. */
  const callEmpty = (method: string, path: string, body?: unknown): Promise<void> => send(method, path, body, () => {});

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
    release: (turn_started_at?: string) => call(ReleaseResponse, "POST", "/api/client/release", turn_started_at === undefined ? undefined : { turn_started_at }),
    calendar: (q?: CalendarQuery) => call(CalendarResponse, "GET", `/api/client/calendar${query(q)}`),
    ownBookings: () => call(OwnBookingsResponse, "GET", "/api/client/bookings"),
    book: (body: CreateBookingRequest) => call(BookingResponse, "POST", "/api/client/bookings", body),
    extend: (id: number, body: ExtendBookingRequest) => call(BookingResponse, "POST", `/api/client/bookings/${id}/extend`, body),
    cancelBooking: (id: number) => callEmpty("DELETE", `/api/client/bookings/${id}`),
    usage: () => call(UsageResponse, "GET", "/api/client/usage"),
    /** PA-96: with the JSON as the service sent it, for the person's file. */
    usageAsSent: () => send("GET", "/api/client/usage", undefined, (res) => readReply(UsageResponse, res)),
    report: (body: CreateReportRequest) => call(CreateReportResponse, "POST", "/api/client/reports", body),
    devices: () => call(DeviceListResponse, "GET", "/api/client/devices"),
    removeDevice: (id: number) => callEmpty("DELETE", `/api/client/devices/${id}`),
    setRequireCode: (enabled: boolean) => call(RequireCodeResponse, "PUT", "/api/client/require-code", { enabled }),
    issueCode: () => call(CodeResponse, "POST", "/api/client/codes"),
    browsers: () => call(BrowsersResponse, "GET", "/api/client/browsers"),
    browserCode: () => call(CodeResponse, "POST", "/api/client/browsers/code"),
    signOutBrowsers: () => call(SignOutBrowsersResponse, "DELETE", "/api/client/browsers"),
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
    adminReports: () => call(AdminReportsResponse, "GET", "/api/admin/reports"),
    adminSetReport: (id: number, done: boolean) => callEmpty("PUT", `/api/admin/reports/${id}`, { done }),
    adminDeleteReport: (id: number) => callEmpty("DELETE", `/api/admin/reports/${id}`),
    /** The live status stream. The timeout covers the response headers only, and the caller watches the open stream. */
    eventsResponse: (signal: AbortSignal) => send("GET", "/api/client/events", undefined, (res) => res, signal),
  };
}
