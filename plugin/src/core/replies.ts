import type * as Shared from "@irl/shared";
import type { Tolerant } from "@irl/shared";

/**
 * The replies that hold a closed list, as the client reads them (PA-423): a value or a kind of a later release is
 * "unknown". The core and the screens take these types from here, so the compiler asks what "unknown" means there.
 */
export type AccountInfo = Tolerant<Shared.AccountInfo>;
export type AdminBackupState = Tolerant<Shared.AdminBackupState>;
export type AdminBooking = Tolerant<Shared.AdminBooking>;
export type AdminCurrentTurnResponse = Tolerant<Shared.AdminCurrentTurnResponse>;
export type AdminHardwareResponse = Tolerant<Shared.AdminHardwareResponse>;
export type AdminSystemResponse = Tolerant<Shared.AdminSystemResponse>;
export type AdminUser = Tolerant<Shared.AdminUser>;
export type BookingInfo = Tolerant<Shared.BookingInfo>;
export type BookingResponse = Tolerant<Shared.BookingResponse>;
export type CalendarResponse = Tolerant<Shared.CalendarResponse>;
export type OwnBookingsResponse = Tolerant<Shared.OwnBookingsResponse>;
export type ProfileResponse = Tolerant<Shared.ProfileResponse>;
export type Role = AccountInfo["role"];
export type StatusResponse = Tolerant<Shared.StatusResponse>;
export type UsageResponse = Tolerant<Shared.UsageResponse>;
/** An event of a kind that this client knows. */
export type StreamEvent = Exclude<Tolerant<Shared.StreamEvent>, { type: "unknown" }>;
export type NotifyEvent = Exclude<StreamEvent, { type: "status" | "device_notice" }>;

/**
 * Whether this client knows the machine's phase and state. In one of a later release it offers no place in the queue and
 * not the machine (PA-423).
 */
export const isKnown = (s: StatusResponse): boolean => s.machine.phase !== "unknown" && s.machine.state !== "unknown";
