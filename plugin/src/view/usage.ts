import type { UsageResponse } from "@irl/shared";
import { codeLine, deviceLines, formatStamp } from "./devices";
import { changeLine, SCREEN_TEXT_WIDTH } from "./profile";
import { addDays, formatHours, formatLabTime, labDay } from "./time";
import { cutName, fitLine, wrapText } from "./width";

/** PA-18: GET /api/client/usage answers at most the newest 1,000 request records (service/src/http/routes/client.ts). */
export const USAGE_REQUEST_CAP = 1000;

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;
const use = (label: string, a: string, b: string) => label.padEnd(26) + a.padStart(14) + b.padStart(14);
const byProject = (label: string, ...cols: string[]) => label.padEnd(26) + cols[0]!.padStart(10) + cols[1]!.padStart(14) + cols[2]!.padStart(12) + cols[3]!.padStart(12);

/** The words of a booking's state. */
const stateWords = (state: string) => state.replace(/_/g, " ");

/**
 * `/records` (sections 10.1, 11.4 and 12.3): what the service holds about the person. Hours held and sessions from the
 * turns, and requests, machine time and tokens by project from the daily project totals, over the last 7 and 30 lab days
 * up to `now`, then the bookings, devices and profile. The records themselves are saved to a file with `s`.
 */
export function usageView(u: UsageResponse, tz: string, now: number): string[] {
  const today = labDay(now, tz);
  /** The first lab day of the last `n` days, today included. */
  const since = (n: number) => addDays(today, 1 - n);
  const windows = [since(7), since(30)];

  const turns = u.turns.map((t) => ({ day: labDay(Date.parse(t.started_at), tz), ms: (t.ended_at === null ? now : Date.parse(t.ended_at)) - Date.parse(t.started_at) }));
  const held = windows.map((from) => turns.filter((t) => t.day >= from));

  const names = new Map(u.projects.map((p) => [p.id, p.active ? p.name : `${cutName(p.name, 60)} (archived)`]));
  const recent = u.daily_projects.filter((d) => d.day >= windows[1]!);
  const ids = [...new Set(recent.map((d) => d.project_id))].toSorted((a, b) => u.projects.findIndex((p) => p.id === a) - u.projects.findIndex((p) => p.id === b));
  const projectRows = ids.flatMap((id) => {
    const rows = windows.map((from, i) => {
      const days = recent.filter((d) => d.project_id === id && d.day >= from);
      const sum = (k: "request_count" | "prompt_tokens" | "completion_tokens" | "busy_ms") => days.reduce((s, d) => s + d[k], 0);
      return byProject(i === 0 ? "    Last 7 days" : "    Last 30 days", count(sum("request_count")), formatHours(sum("busy_ms")), count(sum("prompt_tokens")), count(sum("completion_tokens")));
    });
    return [`  ${cutName(names.get(id) ?? `Project ${id}`, 72)}`, ...rows];
  });

  const bookings = u.bookings.map((b) => {
    const start = Date.parse(b.start_at);
    return `  ${formatStamp(start, tz)} to ${formatLabTime(Date.parse(b.end_at), tz, start)} · ${stateWords(b.state)}${b.project ? ` · ${b.project.name}` : ""}`;
  });
  // Records can be months old, so the change is dated in full.
  const change = changeLine(u.profile, tz, (ms) => formatStamp(ms, tz));
  const a = u.account;

  const lines = [
    `Your records · times in the lab's zone, ${tz}`,
    "",
    "Account",
    `  ${cutName(a.display_name, 40)} · ${a.role} · since ${labDay(Date.parse(a.created_at), tz)}`,
    `  ${codeLine(a.require_code)}`,
    ...(a.student_id_stored ? ["  A keyed hash of your student ID is stored. No one can see it."] : []),
    "",
    use("Time held (hours:minutes)", "Last 7 days", "Last 30 days"),
    use("  Hours held", ...(held.map((h) => formatHours(h.reduce((s, t) => s + t.ms, 0))) as [string, string])),
    use("  Sessions", ...(held.map((h) => count(h.length)) as [string, string])),
    "",
    byProject("By project", "Requests", "Machine time", "Tokens in", "Tokens out"),
    ...(projectRows.length > 0 ? projectRows : ["  No requests named a project in the last 30 days."]),
    "",
    "Bookings",
    ...(bookings.length > 0 ? bookings : ["  You have no bookings on record."]),
    "",
    "Devices",
    ...(u.devices.length > 0 ? u.devices.flatMap((d) => deviceLines(d, tz, now)) : ["  No devices are signed in."]),
    "",
    "Profile",
    ...(change === null ? [] : [`  ${change}`]),
    ...(u.profile.body === "" ? ["  You have no profile."] : u.profile.body.split("\n").flatMap((l) => wrapText(`  ${l}`, SCREEN_TEXT_WIDTH))),
    "",
    ...wrapText(
      u.requests.length >= USAGE_REQUEST_CAP
        ? `The service also keeps ${plural(u.daily.length, "daily total")} and may keep more request records than it sends. Only the newest ${count(USAGE_REQUEST_CAP)} reach this laptop, and only they are saved. Save your records to see each one.`
        : `The service also keeps ${plural(u.requests.length, "request record")} and ${plural(u.daily.length, "daily total")}. Save your records to see each one.`,
      SCREEN_TEXT_WIDTH,
    ),
    "",
    "s: save your records to a file · Escape: back",
  ];
  return lines.map((l) => fitLine(l, SCREEN_TEXT_WIDTH));
}

/** PA-96: the file `/records` saves the records to, named for the lab day. */
export const usageFileName = (now: number, tz: string): string => `irl-usage-${labDay(now, tz)}.json`;

/** The question before the records are saved, and its answers. */
export const SAVE_COPY = {
  folder: { title: "Save your records in which folder?", description: "A full path. The file is never written over." },
  title: "Save your records",
  question: (path: string) => `Save your records to ${path}?`,
  buttons: ["Save", "Not now"],
  saved: (path: string) => `Your records are saved to ${path}.`,
} as const;
