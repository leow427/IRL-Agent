import { ApiError } from "../errors";
import { SETTINGS, type SettingKey, type Settings } from "../settings";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** The section 4.4 timers and caps in milliseconds, except the booking step, which stays in minutes (PA-28). */
export interface SharingDurations {
  dailyCapMs: number;
  horizonMs: number;
  noShowMs: number;
  quietReleaseMs: number;
  quietHoldMs: number;
  stillThereLeadMs: number;
  stepMinutes: number;
  leadMs: number;
  queueTurnMs: number;
  walkUpQuietMs: number;
  bookingWarningsMs: number[];
  handoverGraceMs: number;
  claimMs: number;
  contactTimeoutMs: number;
}

export function readDurations(settings: Settings): SharingDurations {
  const get = settings.get.bind(settings);
  return {
    dailyCapMs: get("booking.daily_cap_minutes") * MIN,
    horizonMs: get("booking.horizon_days") * DAY,
    noShowMs: get("booking.no_show_minutes") * MIN,
    quietReleaseMs: get("booking.quiet_release_minutes") * MIN,
    quietHoldMs: get("booking.quiet_hold_minutes") * MIN,
    stillThereLeadMs: get("booking.still_there_lead_minutes") * MIN,
    stepMinutes: get("booking.step_minutes"),
    leadMs: get("booking.lead_minutes") * MIN,
    queueTurnMs: get("walk_up.queue_turn_minutes") * MIN,
    walkUpQuietMs: get("walk_up.quiet_minutes") * MIN,
    bookingWarningsMs: get("walk_up.booking_warning_minutes").map((m) => m * MIN),
    handoverGraceMs: get("turn.handover_grace_seconds") * 1000,
    claimMs: get("queue.claim_minutes") * MIN,
    contactTimeoutMs: get("queue.contact_timeout_minutes") * MIN,
  };
}

const n = (all: Record<SettingKey, unknown>, key: SettingKey) => all[key] as number;

/** Combinations that would make a rule meaningless (Review Focus 2, PA-28). */
export const SHARING_CONSTRAINTS: ReadonlyArray<{ id: string; check(all: Record<SettingKey, unknown>): boolean }> = [
  { id: "still_there_lead_before_quiet_release", check: (a) => n(a, "booking.still_there_lead_minutes") < n(a, "booking.quiet_release_minutes") },
  { id: "quiet_release_within_hold", check: (a) => n(a, "booking.quiet_release_minutes") <= n(a, "booking.quiet_hold_minutes") },
  { id: "handover_grace_within_no_show", check: (a) => n(a, "turn.handover_grace_seconds") < n(a, "booking.no_show_minutes") * 60 },
  { id: "step_divides_day", check: (a) => 1440 % n(a, "booking.step_minutes") === 0 },
  { id: "step_divides_cap", check: (a) => n(a, "booking.daily_cap_minutes") % n(a, "booking.step_minutes") === 0 },
];

/**
 * Settings whose set refuses a combination that breaks a constraint, or a capacity that `checkCapacity` throws for, and
 * reports every accepted change to onChange.
 */
export function withSettingConstraints(inner: Settings, onChange: (key: SettingKey) => void, checkCapacity: (capacity: number) => void = () => {}): Settings {
  return {
    get: inner.get.bind(inner),
    all: inner.all.bind(inner),
    set(key, value, actor) {
      // An unknown key or an invalid value is left to inner.set, which refuses it with its own error.
      const parsed = Object.hasOwn(SETTINGS, key) ? SETTINGS[key].schema.safeParse(value) : null;
      if (parsed?.success) {
        const all = { ...inner.all(), [key]: parsed.data };
        const failed = SHARING_CONSTRAINTS.find((c) => !c.check(all));
        if (failed) throw new ApiError("invalid_request", "That combination of settings is not allowed.", { constraint: failed.id });
        if (key === "machine.capacity") checkCapacity(parsed.data as number);
      }
      const stored = inner.set(key, value, actor);
      onChange(key);
      return stored;
    },
  };
}
