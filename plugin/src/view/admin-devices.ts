import type { AdminDevice } from "@irl/shared";
import { deviceLines } from "./devices";
import { type AdminListRow, type Column, ROW_TEXT_WIDTH, table } from "./table";
import { cutName } from "./width";

const COLUMNS: Column[] = [
  { title: "Person", width: 20 },
  { title: "Device", width: "rest" },
  { title: "Platform", width: 10 },
  { title: "", width: 11 },
];

/**
 * The Devices screen of `/admin` (section 10.2): every device with its person, or those of the person filtered by, its
 * platform, last use, enrollment and first-day limits (section 5.6). `currentDeviceId` is null when the service does
 * not name this client's device, because the client is too old. `tz` is null without a status, which names the lab's
 * zone.
 */
export function devicesAdminView(
  list: AdminDevice[],
  o: { currentDeviceId: number | null; filterUserId: number | null; now: number; tz: string | null },
): { header: string[]; rows: AdminListRow<number>[] } {
  const shown = o.filterUserId === null ? list : list.filter((d) => d.user_id === o.filterUserId);
  if (shown.length === 0) return { header: [o.filterUserId === null ? "No devices are enrolled." : "This person has no devices. Press f to show everyone's."], rows: [] };
  const of = o.filterUserId === null ? "" : ` of ${cutName(shown[0]!.user_display_name, 50)}`;
  const [heading, ...firstLines] = table(
    COLUMNS,
    shown.map((d) => [d.user_display_name, d.name, d.platform, d.id === o.currentDeviceId ? "this device" : ""]),
    ROW_TEXT_WIDTH,
  );
  return {
    header: [
      `${shown.length} device${shown.length === 1 ? "" : "s"}${of}`,
      o.tz === null ? "Times are in UTC." : `Times are in the lab's zone, ${o.tz}.`,
      ...(o.currentDeviceId === null ? ["This client is too old to know which of these devices it is."] : []),
      "",
      `  ${heading}`,
    ],
    // The lines of `/devices` after its first, which is the table's here, with two columns less of indentation.
    rows: shown.map((d, i) => ({ key: d.id, lines: [firstLines[i]!, ...deviceLines(d, o.tz ?? "UTC", o.now).slice(1).map((l) => l.slice(2))] })),
  };
}

/** The question before a device is removed. `isCurrent` is null when the device may be the one in use. */
export function removeDeviceConfirm(d: AdminDevice, isCurrent: boolean | null): string {
  if (isCurrent) return "This is the device you are using. Removing it signs you out here, and you must enroll it again.";
  const person = cutName(d.user_display_name, 30);
  return `Remove ${cutName(d.name, 30)} of ${person}? It stops working at once, and ${person} must enroll it again to use it.${isCurrent === null ? " It may be the device you are using." : ""}`;
}
