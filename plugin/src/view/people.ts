import type { AdminDevice } from "@irl/shared";
import type { AdminUser, ProfileResponse } from "../core/replies";
import { accountNames } from "./admin";
import { formatStamp } from "./devices";
import { MISMATCH } from "./greeting";
import { screenTextWidth } from "./profile";
import { type AdminListRow, type Column, rowTextWidth, table } from "./table";
import { formatLocalTime, labDay } from "./time";
import { cutName, wrapText } from "./width";

const COLUMNS: Column[] = [
  { title: "Person", width: "rest" },
  { title: "Role", width: 5 },
  { title: "Status", width: 8 },
  { title: "Devices", width: 7, align: "right" },
  { title: "Last used", width: 10 },
  { title: "Code", width: 4 },
];
/** The room for a name in its column, which leaves space for "(you)". */
const NAME_WIDTH = 23;

/**
 * The People screen of `/admin` (section 10.2): active people by name, then disabled ones, the newest first (PA-220).
 * `tz` is null without a status, which names the lab's zone. The detail has the person's whole name.
 */
export function peopleView(
  users: AdminUser[],
  devices: AdminDevice[],
  o: { selfUserId: number | null; tz: string | null },
): { header: string[]; rows: AdminListRow<number>[]; detail(id: number): string[] } {
  const tz = o.tz ?? "UTC";
  const day = (iso: string) => labDay(Date.parse(iso), tz);
  const active = users.filter((u) => u.status === "active").sort((a, b) => a.display_name.localeCompare(b.display_name) || a.id - b.id);
  const disabled = users.filter((u) => u.status === "disabled").sort((a, b) => Date.parse(b.disabled_at ?? "") - Date.parse(a.disabled_at ?? "") || a.id - b.id);
  const other = users.filter((u) => u.status === "unknown");
  const shown = [...active, ...other, ...disabled];
  const names = accountNames(users.map((u) => [u.id, u.display_name]), NAME_WIDTH);
  const [heading, ...lines] = table(
    COLUMNS,
    shown.map((u) => {
      const used = devices.filter((d) => d.user_id === u.id).map((d) => Date.parse(d.last_used_at));
      const off = u.status === "disabled";
      return [
        `${names.get(u.id)}${u.id === o.selfUserId ? " (you)" : ""}`,
        // The column holds the two roles it knows.
        u.role === "unknown" ? "other" : u.role,
        u.status,
        String(used.length),
        // Disabling deletes the devices, so "never" would be false.
        off ? "-" : used.length === 0 ? "never" : labDay(Math.max(...used), tz),
        off ? "-" : u.require_code.enabled || u.require_code.enforced_by_role ? "yes" : "no",
      ];
    }),
    rowTextWidth(),
  );
  return {
    header: [
      `${active.length} active, ${disabled.length} disabled${other.length === 0 ? "" : `, ${other.length} not known`}`,
      o.tz === null ? "Days are in UTC." : `Days are in the lab's zone, ${o.tz}.`,
      "Last used: on current devices. Code: a new device needs a one-time code.",
      "",
      `  ${heading}`,
    ],
    rows: shown.map((u, i) => ({ key: u.id, lines: [lines[i]!] })),
    detail(id) {
      const u = users.find((x) => x.id === id);
      if (u === undefined) return [];
      return [
        ...wrapText(`${cutName(u.display_name, Infinity)} was added on ${day(u.created_at)}.`, screenTextWidth()),
        ...(u.disabled_at === null ? [] : [`Disabled on ${day(u.disabled_at)}.`, ADD_AGAIN]),
      ];
    },
  };
}

const ADD_AGAIN = "To give them access again, add them as a new person.";

/** The columns a name takes in a question. */
export const QUESTION_NAME_WIDTH = 40;
const cut = (name: string) => cutName(name, QUESTION_NAME_WIDTH);

/** Section 5.7: what disabling does. */
export const disableConfirm = (name: string): string =>
  `Disable ${cut(name)}? This cannot be undone. Their devices, their profile and their stored student ID are deleted, and their future bookings are cancelled. Their records stay for the retention periods. ${ADD_AGAIN}`;

/** Section 5.4: what a change of role does. */
export const roleConfirm = (name: string, to: "admin" | "staff"): string =>
  to === "admin"
    ? `Make ${cut(name)} an admin? Their devices are removed and their unused codes are cancelled. They enroll again with a one-time code.`
    : `Make ${cut(name)} staff? They keep their devices and lose the admin screens.`;

/** The code, shown once. `tz` is null without a status, which names the lab's zone. */
export const codeShown = (name: string, code: string, expiresAt: number, tz: string | null): string =>
  `One-time code for ${cut(name)}: ${code}. It works once, until ${formatLocalTime(expiresAt, tz ?? "UTC")}${tz === null ? " UTC" : ""}. Give it to them in person.`;

/** PA-219: the offer after a person is added, or null when they need no code. */
export const afterAddPrompt = (user: AdminUser): string | null =>
  user.role === "admin" ? `Issue a one-time code for ${cut(user.display_name)} now? An admin's devices must be enrolled with one.` : null;

/** PA-82: an admin's edit waits for the person. */
export const adminProfileNote = (name: string): string => `${cut(name)} is asked to accept your change before their agent uses it.`;

/** Who changed a person's profile last and when, or null when nobody has. */
export function lastChange(p: ProfileResponse, tz: string | null): string | null {
  if (p.updated_at === null) return null;
  const by = p.updated_by === "unknown" ? "" : ` by ${p.updated_by === "admin" ? "an admin" : "the person"}`;
  return `Last changed${by} on ${formatStamp(Date.parse(p.updated_at), tz ?? "UTC")}${tz === null ? " UTC" : ""}.`;
}

/** A person's profile as an admin reads it, in lines of a screen. A control character in it becomes a space. */
export function profileLines(name: string, p: ProfileResponse, tz: string | null): string[] {
  const change = lastChange(p, tz);
  return [
    `The profile of ${cut(name)}.`,
    ...(change === null ? [] : [change]),
    "",
    ...(p.body === "" ? ["The profile is empty."] : p.body.split(/\r?\n/).flatMap((l) => wrapText(l.replace(/[^\P{Cc}\t]/gu, " "), screenTextWidth()))),
  ];
}

/** The longest display name, as the service counts it. */
export const DISPLAY_NAME_MAX = 80;

/** The answer to a corrected student ID when the service does not know the change (PA-437). */
export const OLDER_SERVICE_STUDENT_ID = "The lab service is an earlier release, which cannot change a student ID. Nothing was changed.";

/** The other words of the People screen and of the screen of one person's profile. */
export const PEOPLE_COPY = {
  addName: { title: "Add a person", description: "Their name, as everyone in the lab sees it: 1 to 80 characters." },
  addStudentId: { title: "Their student ID", description: "5 to 12 digits. Only a keyed hash of it is stored." },
  addRole: "Their role",
  studentId: (name: string) => ({
    title: "Correct the student ID",
    description: `The right student ID of ${cut(name)}, 5 to 12 digits. The stored one cannot be shown. Their devices stay. Their unused codes are cancelled, and browsers that signed in with a student ID are signed out.`,
  }),
  studentIdSaved: (name: string) => `Saved. ${cut(name)} signs in on a new laptop with this student ID.`,
  rename: { title: "Rename the person", description: "A name of 1 to 80 characters." },
  tooLong: "A name holds at most 80 characters.",
  notKnown: `This client does not know the role or the status of this account, so it was left as it is. ${MISMATCH}`,
  disabled: `This account is disabled, which cannot be undone. ${ADD_AGAIN}`,
  disableTitle: "Disable this person?",
  disableButtons: (name: string) => [`Keep ${cutName(name, 14)}`, `Disable ${cutName(name, 14)}`],
  roleTitle: "Change the role?",
  roleButtons: ["Change it", "Keep it"],
  codeTitle: "One-time code",
  codeButtons: ["Issue a code", "Not now"],
  codeHidden: "The one-time code was not shown, because another dialog is open. Press c to issue a new one.",
  noProfile: "Open a profile from the People screen.",
  editTitle: (name: string) => `Edit the profile of ${cut(name)}`,
  saved: (name: string) => `Saved. ${adminProfileNote(name)}`,
  unsaved: (name: string) => `Your changes to the profile of ${cut(name)} are not saved yet. Save or discard them first.`,
};
