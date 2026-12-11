import { z } from "zod";
import type { Clock } from "./clock";
import type { Db } from "./db/sqlite";
import { ApiError } from "./errors";
import { appendAudit, type AuditActor } from "./records/audit";

const setting = <S extends z.ZodType>(schema: S, def: z.infer<S>) => ({ schema, default: def });
const int = (min: number, max: number) => z.number().int().min(min).max(max);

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
  // The longest wait for the engine's first byte after dispatch; covers Basalt's model reload of about 222 s after an engine crash.
  "gateway.first_byte_timeout_seconds": setting(int(1, 3600), 300),
  // MAJOR.MINOR.PATCH, which is what the client version check compares.
  "client.min_version": setting(z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/).nullable(), null),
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
    z.array(int(1, 60)).max(3).refine((a) => a.every((m, i) => i === 0 || m < a[i - 1]!), "strictly descending"),
    [5, 1],
  ),
  "turn.handover_grace_seconds": setting(int(1, 3600), 60),
  "queue.claim_minutes": setting(int(1, 60), 2),
  "queue.contact_timeout_minutes": setting(int(1, 60), 2),
  // S-21: fixed at 1.
  "machine.capacity": setting(z.literal(1), 1),
  // PA-49.
  "retention.bookings_days": setting(int(1, 3650), 365),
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
        db.run(
          `INSERT INTO settings (key, value, updated_at, updated_by_user_id) VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by_user_id = excluded.updated_by_user_id`,
          key,
          JSON.stringify(next),
          clock.now(),
          actor.kind === "user" ? actor.userId : null,
        );
        // JSON text, so array-valued settings fit the flat audit details.
        appendAudit(db, clock, {
          actor,
          action: "setting.changed",
          targetKind: "setting",
          targetId: key,
          details: { old: JSON.stringify(old), new: JSON.stringify(next) },
        });
        return next;
      });
    },
    all() {
      return Object.fromEntries((Object.keys(SETTINGS) as SettingKey[]).map((k) => [k, get(k)])) as Record<SettingKey, unknown>;
    },
  };
}
