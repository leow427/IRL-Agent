import type { AuditAction, AuditEntry, AuditVerifyResponse } from "@irl/shared";
import { formatStamp } from "./devices";
import { screenTextWidth } from "./profile";
import { type AdminListRow, rowTextWidth } from "./table";
import { fitLine, widthOf, wrapText } from "./width";

/** The kinds of entry the Audit log screen filters by. A prefix is the `action` of `GET /api/admin/audit`. */
export const AUDIT_GROUPS: Array<{ label: string; prefix: string }> = [
  { label: "People and roles", prefix: "user." },
  { label: "Devices", prefix: "device." },
  { label: "One-time codes", prefix: "code." },
  { label: "Code requirement", prefix: "require_code." },
  { label: "Profiles", prefix: "profile." },
  { label: "Projects", prefix: "project." },
  { label: "Bookings", prefix: "booking." },
  { label: "Turns", prefix: "turn." },
  { label: "Maintenance", prefix: "maintenance." },
  { label: "Settings", prefix: "setting." },
  { label: "Dashboard viewers", prefix: "viewer." },
  { label: "Booking page", prefix: "browser." },
  { label: "Backups", prefix: "backup." },
  { label: "Restores", prefix: "database." },
  { label: "Problem reports", prefix: "report." },
  { label: "Alerts", prefix: "alert." },
  { label: "Setup", prefix: "setup." },
  { label: "Audit log", prefix: "audit." },
];

type Value = AuditEntry["details"][string];

/** An entry's parts in words. Its details may be missing, since a changed log is still shown. */
interface Words {
  /** Who acted. */
  who: string;
  /** The target account. */
  target: string;
  /** The id of a target that is no account. */
  id: string;
  details: AuditEntry["details"];
  detail(key: string): string;
  /** "Person B's", or "their own" when the account is the actor's. */
  whose(id: Value | undefined): string;
  time(key: string): string;
  label(key: string): string;
  /** The target viewer of the web dashboard, whose name goes with the removal. */
  viewer: string;
}

const plural = (n: string, one: string) => `${n} ${one}${n === "1" ? "" : "s"}`;
const value = (json: string) => (json === "null" ? "not set" : json);

const AUDIT_SENTENCES: Record<AuditAction, (w: Words, e: AuditEntry) => string> = {
  "setup.admin_created": (w, e) => `${w.who} created ${w.whose(e.target_id)} admin account.`,
  "setup.code_issued": (w) => `${w.who} issued a one-time code for ${w.target}.`,
  "setup.roster_imported": (w) =>
    `${w.who} imported the roster. Rows read: ${w.detail("rows_read")}, staff added: ${w.detail("created_staff")}, admins added: ${w.detail("created_admin")}, already present: ${w.detail("already_present")}.`,
  "user.created": (w) => `${w.who} added ${w.target} as ${w.details.role === "admin" ? "an admin" : w.detail("role")}.`,
  "user.updated": (w, e) => {
    const changes = [
      ...(w.details.name_changed ? ["a new name"] : []),
      ...("new_role" in w.details ? [`the role from ${w.detail("old_role")} to ${w.detail("new_role")}`] : []),
      ...(w.details.devices_removed ? [`${plural(w.detail("devices_removed"), "device")} removed`] : []),
      ...(w.details.codes_removed ? [`${plural(w.detail("codes_removed"), "unused code")} removed`] : []),
    ];
    const account = `${w.whose(e.target_id)} account`;
    return changes.length === 0 ? `${w.who} saved ${account} with no change.` : `${w.who} changed ${account}: ${changes.join(", ")}.`;
  },
  "user.student_id_changed": (w, e) =>
    `${w.who} changed ${w.whose(e.target_id)} student ID${w.details.codes_removed ? `, which removed ${plural(w.detail("codes_removed"), "unused code")}` : ""}.`,
  "user.disabled": (w, e) => `${w.who} disabled ${w.whose(e.target_id)} account.`,
  "code.issued": (w, e) => `${w.who} issued a one-time code for ${w.whose(e.target_id) === "their own" ? "their own account" : w.target}.`,
  "device.enrolled": (w) => `${w.who} enrolled device ${w.id} (${w.detail("platform")}) ${w.details.with_code ? "with" : "without"} a one-time code.`,
  "device.removed": (w) => `${w.who} removed ${w.whose(w.details.user_id)} device ${w.id}.`,
  "require_code.changed": (w, e) => `${w.who} turned ${w.details.enabled ? "on" : "off"} the one-time code for ${w.whose(e.target_id)} new devices.`,
  "setting.changed": (w) => `${w.who} changed the setting "${w.label(w.id)}" from ${value(w.detail("old"))} to ${value(w.detail("new"))}.`,
  "audit.checkpoint": (w) => `${w.who} removed ${w.details.removed_count === 1 ? "1 entry" : `${w.detail("removed_count")} entries`} older than the audit log keeps.`,
  "booking.cancelled": (w) =>
    `${w.who} cancelled ${w.whose(w.details.owner_user_id)} booking ${w.id} ${w.details.state_before === "active" ? "while it was running" : "before it started"}.`,
  "turn.ended": (w) => `${w.who} ended ${w.whose(w.details.holder_user_id)} ${w.details.kind === "walk_up" ? "walk-up " : w.details.kind === "booked" ? "booked " : ""}turn ${w.id}.`,
  "maintenance.mode_changed": (w) => `${w.who} turned maintenance mode ${w.details.on ? "on" : "off"}.`,
  "maintenance.block_created": (w) =>
    `${w.who} blocked out ${w.time("start_at")} to ${w.time("end_at")} for maintenance (block ${w.id})${w.details.cancelled_count ? `, which cancelled ${plural(w.detail("cancelled_count"), "booking")}` : ""}.`,
  "maintenance.block_removed": (w) => `${w.who} removed maintenance block ${w.id}.`,
  "profile.changed": (w, e) => `${w.who} changed ${w.whose(e.target_id)} profile.`,
  "project.created": (w) => `${w.who} created project ${w.id}.`,
  "project.updated": (w) => {
    const done = [...(w.details.name_changed ? ["renamed"] : []), ...("active" in w.details ? [w.details.active ? "restored" : "archived"] : [])];
    return done.length === 0 ? `${w.who} saved project ${w.id} with no change.` : `${w.who} ${done.join(" and ")} project ${w.id}.`;
  },
  "viewer.created": (w) => `${w.who} added ${w.viewer} to the viewers of the web dashboard.`,
  "viewer.link_issued": (w) => `${w.who} made a dashboard link for ${w.viewer}.`,
  "viewer.link_used": (w) => `A browser signed in to the web dashboard with the link of ${w.viewer}.`,
  "viewer.removed": (w) => `${w.who} removed ${w.viewer} from the viewers of the web dashboard.`,
  "browser.signed_in": (w) => `${w.who} signed in a browser to the booking page${w.details.with_code === false ? " with the student ID" : ""}.`,
  "browser.signed_out": (w) => `${w.who} signed ${plural(w.detail("count"), "browser")} out of the booking page.`,
  "backup.requested": (w) => `${w.who} started a backup.`,
  "database.restored": (w) => `${w.who} replaced the database with an earlier copy${"allowed_broken_chain_at" in w.details ? `, whose audit log was already changed or damaged at entry ${w.detail("allowed_broken_chain_at")}` : ""}.`,
  "report.done": (w) => `${w.who} marked problem report ${w.id} as done.`,
  "report.reopened": (w) => `${w.who} opened problem report ${w.id} again.`,
  "report.deleted": (w) => `${w.who} deleted problem report ${w.id}.`,
  "alert.acknowledged": (w) => `${w.who} marked alert ${w.id} as read.`,
};

/**
 * An entry in words, on one line. The log holds ids only, so `names` are the accounts' names of today, and `labels` the
 * settings' names by key and the viewers' by `viewer:{id}`. An action this client does not know reads as its name and details.
 */
export function auditSentence(e: AuditEntry, names: ReadonlyMap<number, string>, labels: ReadonlyMap<string, string>, tz: string): string {
  const sentence = Object.hasOwn(AUDIT_SENTENCES, e.action) ? AUDIT_SENTENCES[e.action as AuditAction] : undefined;
  if (sentence === undefined) return line([e.action, Object.entries(e.details).map(([k, v]) => `${k} ${v}`).join(", ")].filter(Boolean).join(" "));
  const account = (id: Value | undefined) => (id == null ? "an unknown account" : (names.get(Number(id)) ?? `account ${id}`));
  const detail = (key: string) => String(e.details[key] ?? "unknown");
  const who = e.actor_kind === "user" ? account(e.actor_user_id) : e.actor_kind === "setup" ? "The setup tool" : e.actor_kind === "system" ? "The service" : "An unknown actor";
  return line(
    sentence(
      {
        who,
        target: account(e.target_id),
        id: e.target_id ?? "unknown",
        details: e.details,
        detail,
        whose: (id) => (id != null && e.actor_user_id === Number(id) ? "their own" : `${account(id)}'s`),
        time: (key) => {
          const ms = Date.parse(detail(key));
          return Number.isNaN(ms) ? "an unknown time" : formatStamp(ms, tz);
        },
        label: (key) => labels.get(key) ?? key,
        viewer: labels.get(`viewer:${e.target_id}`) ?? `viewer ${e.target_id ?? "unknown"}`,
      },
      e,
    ),
  );
}

/** Without line breaks and other control characters, which a name can hold. */
export const line = (text: string) => fitLine(text, Infinity);

/** The columns of an entry's date and time, "2026-12-01 10:00 AM", and the two spaces after it. */
const STAMP_WIDTH = 21;

/**
 * A sentence after its date and time, in lines of at most `width` columns that start below each other. With fewer than
 * 20 columns beside the stamp, the sentence goes below it instead.
 */
export function stampedLines(at: string, tz: string, sentence: string, width: number): string[] {
  const stamp = formatStamp(Date.parse(at), tz);
  if (width - STAMP_WIDTH < 20) return [stamp, ...wrapText(sentence, Math.max(1, width))];
  return wrapText(sentence, width - STAMP_WIDTH).map((l, i) => (i === 0 ? stamp + " ".repeat(STAMP_WIDTH - widthOf(stamp)) : " ".repeat(STAMP_WIDTH)) + l);
}

/** Whether the log is intact. Section 8.4: each entry holds the hash of the one before it. */
export const chainLine = (chain: AuditVerifyResponse): string =>
  chain.ok
    ? `Audit log: intact, ${chain.checked === 1 ? "1 entry" : `${chain.checked} entries`} checked.`
    : `Audit log: broken at entry ${chain.broken_at_id}. Entries were changed or removed outside the service.`;

/**
 * The Audit log screen of `/admin` (section 10.2): a page of entries, newest first, below whether the log is intact and
 * what it is filtered by. `more` says that older entries follow. `tz` is null without a status, which names the lab's
 * zone.
 */
export function auditView(o: {
  entries: AuditEntry[];
  names: ReadonlyMap<number, string>;
  labels: ReadonlyMap<string, string>;
  tz: string | null;
  chain: AuditVerifyResponse | null;
  group: string | null;
  person: string | null;
  more: boolean;
}): { header: string[]; rows: AdminListRow<number>[] } {
  const tz = o.tz ?? "UTC";
  const empty = o.group === null && o.person === null ? "The audit log is empty." : "No entry matches. Press c to clear the filters.";
  return {
    header: [
      ...(o.chain === null ? [] : wrapText(chainLine(o.chain), screenTextWidth())),
      ...wrapText(line(`Showing ${o.group ?? "everything"}${o.person === null ? "" : `, about ${o.person}`}, newest first.`), screenTextWidth()),
      o.tz === null ? "Times are in UTC." : `Times are in the lab's zone, ${tz}.`,
      ...(o.entries.length === 0 ? [] : [o.more ? "Press ] for older entries." : "No older entries follow."]),
      "",
      ...(o.entries.length === 0 ? [empty] : []),
    ],
    rows: o.entries.map((e) => ({ key: e.id, lines: stampedLines(e.at, tz, auditSentence(e, o.names, o.labels, tz), rowTextWidth()) })),
  };
}
