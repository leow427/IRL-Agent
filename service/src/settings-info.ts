import type { SettingInfo } from "@irl/shared";
import { z } from "zod";
import { SETTINGS, type SettingKey } from "./settings";

/** The groups of the Settings screen, in its order. */
export const SETTING_GROUPS = ["Booking", "Walk-up and queue", "Enrollment", "Requests", "Client", "Notice", "Retention", "Machine", "Dashboard"] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];
type Unit = "minutes" | "seconds" | "days" | "bytes" | "attempts" | "version" | "text" | "dollars" | null;

const info =
  (group: SettingGroup) =>
  (label: string, unit: Unit): { group: SettingGroup; label: string; unit: Unit } => ({ group, label, unit });
const booking = info("Booking");
const queue = info("Walk-up and queue");
const enrollment = info("Enrollment");
const requests = info("Requests");
const client = info("Client");
const notice = info("Notice");
const retention = info("Retention");
const machine = info("Machine");
const dashboard = info("Dashboard");

/** PA-215: each setting in words, of at most 40 characters. The type makes a setting without an entry an error. */
export const SETTING_INFO: Record<SettingKey, ReturnType<ReturnType<typeof info>>> = {
  "booking.daily_cap_minutes": booking("Daily booking cap", "minutes"),
  "booking.horizon_days": booking("How far ahead people can book", "days"),
  "booking.no_show_minutes": booking("No-show time to start a booking", "minutes"),
  "booking.quiet_release_minutes": booking("Quiet release time of a booked turn", "minutes"),
  "booking.quiet_hold_minutes": booking("Quiet hold time after \"still here\"", "minutes"),
  "booking.still_there_lead_minutes": booking("Still-there card lead time", "minutes"),
  "booking.step_minutes": booking("Booking step", "minutes"),
  "booking.lead_minutes": booking("Shortest notice for a booking", "minutes"),
  "walk_up.queue_turn_minutes": queue("Turn length while someone waits", "minutes"),
  "walk_up.quiet_minutes": queue("Quiet time that ends a walk-up turn", "minutes"),
  "walk_up.booking_warning_minutes": queue("Warnings before the turn must end", "minutes"),
  "turn.handover_grace_seconds": queue("Handover grace", "seconds"),
  "queue.claim_minutes": queue("Time to claim an offered turn", "minutes"),
  "queue.contact_timeout_minutes": queue("Contact timeout in the queue", "minutes"),
  "enroll.window_minutes": enrollment("Window for counting sign-in attempts", "minutes"),
  "enroll.id_max_failures": enrollment("Sign-in attempts per student ID", "attempts"),
  "enroll.service_max_failures": enrollment("Sign-in attempts for the whole lab", "attempts"),
  "gateway.max_body_bytes": requests("Largest model request", "bytes"),
  "gateway.stall_timeout_seconds": requests("Longest pause within a reply", "seconds"),
  "gateway.first_byte_timeout_seconds": requests("Longest wait for a reply to start", "seconds"),
  "client.min_version": client("Oldest client version allowed", "version"),
  "client.recommended_version": client("Recommended client version", "version"),
  "support.contact": client("Whom to ask for help", "text"),
  "notice.recorded_text": notice("Notice of what is recorded", "text"),
  "notice.usage_rules_text": notice("Usage rules", "text"),
  // The client asks before one is shortened, with the label without "kept".
  "retention.requests_days": retention("Request records kept", "days"),
  "retention.daily_totals_days": retention("Daily totals kept", "days"),
  "retention.turns_days": retention("Turn records kept", "days"),
  "retention.bookings_days": retention("Booking records kept", "days"),
  "retention.security_events_days": retention("Security events kept", "days"),
  "retention.audit_days": retention("Audit log kept", "days"),
  "retention.disabled_name_days": retention("Names of disabled accounts kept", "days"),
  "retention.hardware_fine_days": retention("Detailed hardware readings kept", "days"),
  "retention.hardware_hourly_days": retention("Hourly hardware readings kept", "days"),
  "retention.reports_days": retention("Problem reports kept", "days"),
  "machine.capacity": machine("People who can hold it at once", null),
  "dashboard.price_per_million_tokens": dashboard("Paid service, price per 1M tokens", "dollars"),
  "dashboard.price_per_kwh": dashboard("Electricity, price per kilowatt-hour", "dollars"),
};

/** PA-215: every setting with its value, default and JSON Schema, in group order and then the registry's. */
export const settingsCatalog = (all: Record<SettingKey, unknown>): SettingInfo[] =>
  SETTING_GROUPS.flatMap((group) =>
    (Object.keys(SETTINGS) as SettingKey[])
      .filter((key) => SETTING_INFO[key].group === group)
      .map((key) => ({ key, ...SETTING_INFO[key], value: all[key], default: SETTINGS[key].default, schema: z.toJSONSchema(SETTINGS[key].schema) })),
  );
