import { z } from "zod";
import type { Clock } from "./clock";
import type { Db } from "./db/sqlite";
import { ApiError } from "./errors";
import { appendAudit, type AuditActor } from "./records/audit";

/** `auditValue` replaces the JSON text of a value in the audit log, for keys whose value must not be kept there. */
const setting = <S extends z.ZodType>(schema: S, def: z.infer<S>, auditValue?: (value: z.infer<S>) => string) => ({ schema, default: def, auditValue });
const int = (min: number, max: number) => z.number().int().min(min).max(max);
// MAJOR.MINOR.PATCH, which is what the client version check compares.
const version = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/).nullable();
// PA-232: in dollars, null for not set. Zero is a price.
const price = (max: number) => setting(z.number().min(0).max(max).nullable(), null);
// PA-80: the audit log keeps the length of a notice text, never the text.
const text = (def: string) => setting(z.string().min(1).max(4000), def, (v) => `${v.length} characters`);

export const NOTICE_DEFAULT =
  "IRL Agent records when you use the lab's model, for how long, and for which project. Admins and the lab's managers can see this. Admins can also see your other usage records. The service also stores your profile file, which admins can read and edit, and the problem reports and questions you send with /report or irl report, which admins can read. They can also reach an admin by email, without your name, through the company Formspree. The IRL service never stores your prompts, replies or code. Work you send to another model goes to that provider and is handled under its terms. The agent can search the web and open pages without asking you, and what it looks up goes to outside companies. Type /records to see everything the service holds about you.";
// A placeholder until the owner and supervisors write the rules (Q-18).
export const USAGE_RULES_DEFAULT = "Use the lab's model for IRL projects only. Nothing illegal or harmful.";

/** Admin settings kept in the database (section 8.6). Defaults: PA-05, PA-06, PA-07, PA-12, section 11.2. */
export const SETTINGS = {
  "enroll.window_minutes": setting(int(1, 1440), 15),
  "enroll.id_max_failures": setting(int(1, 1000), 5),
  "enroll.service_max_failures": setting(int(1, 10000), 50),
  // 64 KiB to 64 MiB.
  "gateway.max_body_bytes": setting(int(65536, 67108864), 16777216),
  // PA-06 (amended): the longest silence once the engine has sent its first byte. Both timeouts are bounded well below
  // the 2^31-1 ms where timers overflow to 1 ms.
  "gateway.stall_timeout_seconds": setting(int(1, 3600), 60),
  // The longest wait for the engine's first byte after dispatch; covers a reload of the model after an engine crash, about 222 s in the phase 1 run.
  "gateway.first_byte_timeout_seconds": setting(int(1, 3600), 300),
  "client.min_version": setting(version, null),
  // PA-79.
  "client.recommended_version": setting(version, null),
  "notice.recorded_text": text(NOTICE_DEFAULT),
  "notice.usage_rules_text": text(USAGE_RULES_DEFAULT),
  "retention.requests_days": setting(int(1, 3650), 90),
  "retention.daily_totals_days": setting(int(1, 3650), 365),
  "retention.turns_days": setting(int(1, 3650), 365),
  // Floors at the section 11.2 periods (owner decision): admins can lengthen these, never shorten them.
  "retention.security_events_days": setting(int(30, 3650), 30),
  "retention.audit_days": setting(int(730, 3650), 730),
  "retention.disabled_name_days": setting(int(1, 3650), 365),
  // Section 4.4 (D-30). Cross-key rules are in scheduler/setting-constraints.ts.
  "booking.daily_cap_minutes": setting(int(15, 1440), 300),
  "booking.horizon_days": setting(int(1, 60), 7),
  "booking.no_show_minutes": setting(int(1, 60), 5),
  "booking.quiet_release_minutes": setting(int(1, 1440), 30),
  "booking.quiet_hold_minutes": setting(int(1, 1440), 60),
  // S-10: the card appears this long before the quiet release.
  "booking.still_there_lead_minutes": setting(int(1, 1440), 5),
  "booking.step_minutes": setting(int(1, 1440), 15),
  "booking.lead_minutes": setting(int(0, 1440), 30),
  "walk_up.queue_turn_minutes": setting(int(1, 1440), 15),
  "walk_up.quiet_minutes": setting(int(1, 1440), 10),
  "walk_up.booking_warning_minutes": setting(
    z.array(int(1, 60)).max(3).refine((a) => a.every((m, i) => i === 0 || m < a[i - 1]!), "strictly descending")
      // JSON Schema cannot hold that rule, so the Settings screen shows this sentence.
      .describe("Write the largest first."),
    [5, 1],
  ),
  "turn.handover_grace_seconds": setting(int(1, 3600), 60),
  "queue.claim_minutes": setting(int(1, 60), 2),
  "queue.contact_timeout_minutes": setting(int(1, 60), 2),
  // S-21. The engine must have as many slots (`max-running`), so the lab changes both together.
  "machine.capacity": setting(int(1, 4), 1),
  // PA-49.
  "retention.bookings_days": setting(int(1, 3650), 365),
  // PA-204.
  "retention.hardware_fine_days": setting(int(1, 30), 2),
  "retention.hardware_hourly_days": setting(int(1, 3650), 365),
  "dashboard.price_per_million_tokens": price(1000),
  "dashboard.price_per_kwh": price(10),
  // D-66: whom to ask for help, on one line, null for nobody. Its audit entry holds the length only: it can name a person.
  "support.contact": setting(z.string().regex(/^\P{Cc}{1,200}$/u).nullable(), null, (v) => (v === null ? "none" : `${v.length} characters`)),
  "retention.reports_days": setting(int(1, 3650), 90),
};

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]["schema"]>;

export interface Settings {
  get<K extends SettingKey>(key: K): SettingValue<K>;
  set<K extends SettingKey>(key: K, value: unknown, actor: AuditActor): SettingValue<K>;
  all(): Record<SettingKey, unknown>;
}

export function createSettings(db: Db, clock: Clock): Settings {
  const get = <K extends SettingKey>(key: K): SettingValue<K> => {
    const def = SETTINGS[key].default as SettingValue<K>;
    const row = db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key);
    if (!row) return def;
    // A corrupt or out-of-range row reads as the default, so it cannot break readers or bypass the schema; set repairs it.
    try {
      const parsed = SETTINGS[key].schema.safeParse(JSON.parse(row.value));
      return parsed.success ? (parsed.data as SettingValue<K>) : def;
    } catch {
      return def;
    }
  };
  return {
    get,
    set(key, value, actor) {
      // The admin route passes a key from the URL; hasOwn keeps out "__proto__" and the like.
      if (!Object.hasOwn(SETTINGS, key)) throw new ApiError("not_found", "Unknown setting.");
      const parsed = SETTINGS[key].schema.safeParse(value);
      // Never the Zod issues: they can quote the submitted value.
      if (!parsed.success) throw new ApiError("invalid_request", "Invalid setting value.", { key });
      const next = parsed.data as SettingValue<typeof key>;
      return db.transaction(() => {
        const old = get(key);
        const value = JSON.stringify(next);
        // Without a row the setting follows the default again, also one that a later release changes.
        if (value === JSON.stringify(SETTINGS[key].default)) db.run("DELETE FROM settings WHERE key = ?", key);
        else
          db.run(
            `INSERT INTO settings (key, value, updated_at, updated_by_user_id) VALUES (?, ?, ?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by_user_id = excluded.updated_by_user_id`,
            key,
            value,
            clock.now(),
            actor.kind === "user" ? actor.userId : null,
          );
        // JSON text, so array-valued settings fit the flat audit details.
        const show = (SETTINGS[key].auditValue as ((v: SettingValue<typeof key>) => string) | undefined) ?? JSON.stringify;
        appendAudit(db, clock, {
          actor,
          action: "setting.changed",
          targetKind: "setting",
          targetId: key,
          details: { old: show(old), new: show(next) },
        });
        return next;
      });
    },
    all() {
      return Object.fromEntries((Object.keys(SETTINGS) as SettingKey[]).map((k) => [k, get(k)])) as Record<SettingKey, unknown>;
    },
  };
}
