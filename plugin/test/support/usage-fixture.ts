import type { UsageResponse } from "@irl/shared";
import { at, MIN } from "./status-fixtures";

export const device = { id: 1, name: "Test laptop", platform: "macOS", enrolled_at: "2026-12-01T15:00:00Z", last_used_at: at(-5 * MIN), limited_until: null };
const turn = (started_at: string, ended_at: string | null) => ({ kind: "walk_up", started_at, ended_at, end_reason: ended_at === null ? null : "released", projects: [] });
export const totals = (day: string, project_id: number, request_count: number, prompt_tokens: number, completion_tokens: number, busy_min: number) => ({
  day,
  project_id,
  request_count,
  prompt_tokens,
  completion_tokens,
  busy_ms: busy_min * MIN,
});

/** Person B's records on Monday 14 at 1:45 PM lab time. The last 7 lab days start on Tuesday 8, the last 30 on Sunday 15 November. */
export function usage(over: Partial<UsageResponse> = {}): UsageResponse {
  return {
    account: { id: 2, display_name: "Person B", role: "staff", require_code: { enabled: false, enforced_by_role: false }, created_at: "2026-12-01T15:00:00Z", student_id_stored: true },
    devices: [device],
    browsers: 0,
    reports: [],
    daily: [{ day: "2026-12-14", request_count: 12, refused_count: 0, error_count: 0, prompt_tokens: 10230, completion_tokens: 4100, busy_ms: 42 * MIN }],
    turns: [
      turn(at(-60 * MIN), at(-30 * MIN)),
      // Still held: counted up to now.
      turn(at(-10 * MIN), null),
      turn("2026-12-01T15:00:00Z", "2026-12-01T17:00:00Z"),
      // 11:30 PM on Monday 7, lab time: the day before the last 7 days.
      turn("2026-12-08T05:30:00Z", "2026-12-08T06:30:00Z"),
      turn("2026-10-01T15:00:00Z", "2026-10-01T16:00:00Z"),
    ],
    requests: [],
    bookings: [
      {
        id: 4,
        owner: { display_name: "Person B" },
        yours: true,
        start_at: "2026-12-15T15:00:00Z",
        end_at: "2026-12-15T16:00:00Z",
        state: "scheduled",
        started_at: null,
        ended_at: null,
        end_reason: null,
        project: { id: 1, name: "Robot arm" },
      },
    ],
    profile: { body: "Prefers short answers.", digest: "d", updated_at: "2026-12-02T15:00:00Z", updated_by: "admin", updated_by_device: null },
    projects: [
      { id: 1, name: "Robot arm", active: true },
      { id: 2, name: "Old project", active: false },
      { id: 3, name: "Unused", active: true },
    ],
    daily_projects: [
      totals("2026-12-14", 1, 12, 10230, 4100, 42),
      totals("2026-12-07", 1, 100, 100000, 36000, 260),
      totals("2026-12-10", 2, 3, 900, 300, 5),
      totals("2026-11-01", 1, 50, 5000, 5000, 60),
    ],
    ...over,
  };
}
