import type { AccountInfo, DeviceInfo, DeviceListResponse } from "@irl/shared";
import { SCREEN_TEXT_WIDTH } from "./profile";
import { formatLabTime, formatLocalTime, labDay } from "./time";
import { cutName, fitLine } from "./width";

/** What `/devices` shows: the account's devices and its one-time code setting (section 5.3). */
export type DevicesShown = DeviceListResponse & { require_code: AccountInfo["require_code"] };

/** "2026-12-01 9:00 AM" on the lab's clock: records can be months old, so the date is written in full. */
export const formatStamp = (ms: number, tz: string): string => `${labDay(ms, tz)} ${formatLocalTime(ms, tz)}`;

/** Section 5.3 and D-40: whether new devices need a code, in words. */
export const codeLine = (r: AccountInfo["require_code"]): string =>
  `One-time code for new devices: ${r.enforced_by_role ? "on, always for admin accounts" : r.enabled ? "on" : "off"}`;

/**
 * A device in two lines, a third under first-day limits (section 5.6), the first starting with `mark`. The name is cut,
 * so the words after it stay on screen.
 */
export function deviceLines(d: DeviceInfo & { current?: boolean }, tz: string, now: number, mark = "  "): string[] {
  const limited = d.limited_until !== null && Date.parse(d.limited_until) > now ? d.limited_until : null;
  return [
    `${mark}${cutName(d.name, 30)} · ${d.platform}${d.current ? " · this device" : ""}`,
    `    Enrolled ${formatStamp(Date.parse(d.enrolled_at), tz)} · last used ${formatStamp(Date.parse(d.last_used_at), tz)}`,
    ...(limited === null ? [] : [`    First-day limits: limited until ${formatLabTime(Date.parse(limited), tz, now)}`]),
  ];
}

export const DEVICES_COPY = {
  removeTitle: "Remove this device?",
  /** D-40 and section 5.7: with the code on, signing in again also needs a code, which the removed laptop cannot make. */
  remove: (d: DeviceInfo & { current: boolean }, r: AccountInfo["require_code"]) => {
    const name = cutName(d.name, 30);
    if (!r.enabled && !r.enforced_by_role)
      return d.current ? `${name} is the laptop you are using. It is signed out at once and signs in again with your student ID.` : `${name} is signed out and signs in again with your student ID.`;
    const code = "Signing in again needs your student ID and a one-time code from another of your devices or from an admin.";
    return d.current ? `${name} is the laptop you are using. It is signed out at once. ${code}` : `${name} is signed out. ${code}`;
  },
  removeButtons: ["Remove", "Keep it"],
  codeTitle: "One-time code",
  code: (code: string, expires: number, tz: string, now: number) => `Code ${code}, valid until ${formatLabTime(expires, tz, now)}. Enter it on the new laptop.`,
} as const;

/** `/devices` (section 5.5): each device with its last use, the `selected` one marked with `>`, and the code setting. */
export function devicesView(list: DevicesShown, tz: string, now: number, selected: number): string[] {
  const rows = list.devices.flatMap((d, i) => deviceLines(d, tz, now, i === selected ? "> " : "  "));
  return [
    `Your devices · times in the lab's zone, ${tz}`,
    "",
    codeLine(list.require_code),
    "",
    ...(rows.length > 0 ? rows : ["No devices are signed in."]),
    "",
    "Up and Down: select · d: remove it · g: generate a one-time code",
    "c: turn the one-time code on or off · Escape: back",
  ].map((l) => fitLine(l, SCREEN_TEXT_WIDTH));
}
