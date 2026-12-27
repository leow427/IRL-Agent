import type { BookingInfo, StatusResponse } from "../../src/core/replies";
import type { ClientState } from "../../src/core/store";

/** 2026-12-14, a Monday, in the lab's zone America/Chicago (UTC-6). */
export const TZ = "America/Chicago";
/** 1:45 PM lab time. */
export const NOW = Date.parse("2026-12-14T19:45:00Z");
export const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
export const MIN = 60_000;

type Machine = StatusResponse["machine"];

/** A free machine with nothing booked, as GET /api/client/status answers it, with the given fields replaced. */
export function status(over: Partial<Omit<StatusResponse, "machine">> & { machine?: Partial<Machine> } = {}): StatusResponse {
  const { machine, ...rest } = over;
  return {
    machine: {
      state: "free",
      held_by_you: false,
      holder: null,
      turn: null,
      phase: "free",
      free_at: null,
      free_at_may_move: false,
      handover_until: null,
      offer: null,
      reserved: null,
      ...machine,
    },
    model: { name: "IRL", available: true },
    timers_paused: false,
    maintenance: { mode: false, block: null },
    your_turn: null,
    cards: [],
    queue: { entries: [], your_position: null },
    next_booking: null,
    your_last_turn: null,
    time_zone: TZ,
    now: at(0),
    rules: { step_minutes: 15, lead_minutes: 0, horizon_days: 14, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5 },
    alerts: null,
    ...rest,
  };
}

/** A signed-in client in contact with the service, with the given fields replaced. */
export function state(over: Partial<ClientState> = {}): ClientState {
  return {
    account: { userId: 2, displayName: "Person B", role: "staff", limitedUntil: null },
    service: "ok",
    updateAvailable: null,
    status: status(),
    clockOffset: 0,
    hold: null,
    greeting: null,
    limits: null,
    deviceNotices: [],
    memoryEnabled: false,
    noticeDue: false,
    ...over,
  };
}

/** A booking as the calendar and the own bookings list answer it, with the given fields replaced. */
export function booking(id: number, name: string, start: string, end: string, over: Partial<BookingInfo> = {}): BookingInfo {
  return {
    id,
    owner: { display_name: name },
    yours: false,
    start_at: start,
    end_at: end,
    state: "scheduled",
    started_at: null,
    ended_at: null,
    end_reason: null,
    project: null,
    ...over,
  };
}

type Holder = NonNullable<Machine["holders"]>[number];
/** An open walk-up turn that began 10 minutes ago, with the given fields replaced. */
export const holder = (name: string, over: Partial<Holder> = {}): Holder => ({
  display_name: name,
  you: false,
  kind: "walk_up",
  started_at: at(-10 * MIN),
  free_at: null,
  free_at_may_move: false,
  ...over,
});
