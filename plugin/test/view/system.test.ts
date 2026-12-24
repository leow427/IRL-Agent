import { SECURITY_EVENT_TYPES, type Alert, type SecurityEventListResponse } from "@irl/shared";
import { expect, test } from "bun:test";
import type { AdminSystemResponse } from "../../src/core/replies";
import { accountNames } from "../../src/view/admin";
import { BACKUP_REASONS, SECURITY_EVENT_TEXT, systemView } from "../../src/view/system";
import { followColumns, widthOf } from "../../src/view/width";

type Events = SecurityEventListResponse["events"];
const GIB = 2 ** 30;

/** Years before any run, so an age counted from the real clock, not from `now`, fails. */
const system = (o: { [K in keyof AdminSystemResponse]?: AdminSystemResponse[K] extends object | null ? Partial<AdminSystemResponse[K]> | null : AdminSystemResponse[K] } = {}): AdminSystemResponse => ({
  now: "2020-12-20T21:05:00.000Z",
  time_zone: "America/Chicago",
  database_bytes: 12.5 * 2 ** 20,
  certificate: { state: "not_set_up" },
  backup: { state: "not_set_up" },
  ...(o as object),
  versions: { service: "0.0.0", schema: 6, bun: "1.4.5", engine: "0.0.0-test", engine_from_last_reading: false, model: "irl", upstream_model: "fake-model", client_min: null, client_recommended: "1.3.0", ...o.versions },
  health: {
    service_started_at: "2020-12-14T15:00:00.000Z", model_available: true, model_down_since: null, maintenance: false,
    engine_read_at: "2020-12-20T21:02:00.000Z", engine_failing_since: null, ...o.health,
  },
  disk: o.disk === null ? null : { free_bytes: 420.25 * GIB, total_bytes: 931 * GIB, used_pct: 54, warn: false, ...o.disk },
  security_events: { last_24h: 2, last_30d: 1204, ...o.security_events },
});
const event = (type: string, o: Partial<Events[number]> = {}): Events[number] => ({ id: 1, at: "2020-12-20T20:59:00.000Z", type, user_id: null, details: {}, ...o });
const NAMES = new Map([[2, "Person B"]]);
const view = (o: Parameters<typeof system>[0] = {}, events: Events | string = [], names: ReadonlyMap<number, string> | null = NAMES, alerts: Alert[] | string = []) =>
  systemView(system(o), events, names, alerts);
const alert = (id: number, text: string, o: Partial<Alert> = {}): Alert => ({
  id, kind: "backup", text, raised_at: "2020-12-20T20:59:00.000Z", cleared_at: null, acknowledged_at: null, acknowledged_by: null, ...o,
});
const text = (...a: Parameters<typeof view>) => view(...a).join(" ").replace(/ +/g, " ");

test("13.5: versions, health, disk space, certificate expiry, the last backup and recent security events are all shown in words", () => {
  expect(view({}, [event("enroll_bad_code", { user_id: 2 }), event("enroll_no_match", { at: "2020-12-20T05:30:00.000Z" })])).toEqual([
    "As of 2020-12-20 3:05 PM lab time",
    "",
    "Alerts",
    "No alerts.",
    "",
    "Versions",
    "Service 0.0.0, database schema 6, Bun 1.4.5.",
    "Engine 0.0.0-test, model irl (engine name fake-model).",
    "Client: minimum none, recommended 1.3.0.",
    "",
    "Health",
    "Service up since 2020-12-14 9:00 AM.",
    "Model: available.",
    "Maintenance mode: off.",
    "Engine reading: 3 minutes ago.",
    "",
    "Disk",
    "420.3 GiB free of 931 GiB, 54 percent used. Database 12.5 MiB.",
    "",
    "Certificate and backup",
    "Certificate expiry: not set up yet.",
    "Last backup: not set up yet.",
    "",
    "Security events",
    "2 in the last 24 hours, 1,204 in the last 30 days.",
    "2020-12-20 2:59 PM   Sign-in refused for Person B: wrong or expired",
    "                     one-time code.",
    // 5:30 AM in UTC is the evening before in the lab.
    "2020-12-19 11:30 PM  Sign-in refused: the student ID matched no account.",
  ]);
});

test("a model that is down, maintenance and a failing engine reading are each said", () => {
  const down = { model_available: false, model_down_since: "2020-12-20T20:00:00.000Z", maintenance: true, engine_failing_since: "2020-12-20T19:59:00.000Z" };
  const shown = text({ health: down as AdminSystemResponse["health"] });
  expect(shown).toContain("Model: down since 2020-12-20 2:00 PM. Timers are paused. Maintenance mode: on.");
  expect(shown).toContain("No reading from the engine since 2020-12-20 1:59 PM. It may be down or loading the model.");
  expect(shown).not.toContain("Engine reading:");
  // What an engine that is not read runs now is not known.
  expect(shown).toContain("Engine 0.0.0-test at its last reading, model irl");
});

test("PA-416: the watchdog's last run, a warning when it is late, and nothing from an older service", () => {
  const said = (watchdog?: AdminSystemResponse["watchdog"]) => {
    const lines = view(watchdog === undefined ? {} : { watchdog });
    for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(75);
    return lines.slice(lines.findIndex((l) => l.startsWith("Engine reading")) + 1, lines.indexOf("Disk") - 1).join(" ");
  };
  const at = "2020-12-20T21:03:00.000Z";
  expect(said()).toBe("");
  expect(said(null)).toBe("Watchdog: not set up yet.");
  expect(said({ last_run_at: null, warn: false })).toBe("Watchdog: no run yet since the service started.");
  expect(said({ last_run_at: at, warn: false })).toBe("Watchdog: last run 2 minutes ago.");
  expect(said({ last_run_at: at, warn: true })).toBe("Warning: the watchdog has not run since 2020-12-20 3:03 PM. Check its scheduled task and the configuration file.");
  expect(said({ last_run_at: null, warn: true })).toBe("Warning: the watchdog has not run since the service started. Check its scheduled task and the configuration file.");
});

test("before the first engine reading, the engine is unknown and no age is made up", () => {
  const shown = text({ health: { engine_read_at: null } as AdminSystemResponse["health"], versions: { engine: null } as AdminSystemResponse["versions"] });
  expect(shown).toContain("Engine unknown, model irl");
  expect(shown).toContain("No reading from the engine yet.");
  expect(shown).not.toContain("Engine reading:");
});

test("the four states of the backup are each said in words", () => {
  const said = (backup: AdminSystemResponse["backup"]) => {
    const lines = view({ backup });
    for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(75);
    return lines.slice(lines.indexOf("Certificate and backup") + 2, lines.indexOf("Security events") - 1).join(" ");
  };
  const at = "2020-12-20T09:05:00.000Z";
  const file = "irl-backup-2020-12-20-0305-0a1b2c3d.db.age";
  expect(said({ state: "not_set_up" })).toBe("Last backup: not set up yet.");
  expect(said({ state: "pending" })).toBe("Last backup: none yet. The first one runs after 3:00 AM.");
  expect(said({ state: "ok", at, file })).toBe(`Last backup: 2020-12-20 3:05 AM, ${file}.`);
  const failing = (error: Exclude<keyof typeof BACKUP_REASONS, "unknown">, last_ok_at: string | null) => said({ state: "failing", since: at, error, last_ok_at });
  for (const [error, reason] of Object.entries({
    snapshot_failed: "the database copy could not be made",
    check_failed: "the database copy failed its check",
    destination_unavailable: "the backup folder could not be written",
    encrypt_failed: "the encryption tool failed",
    overdue: "no backup has run",
  })) {
    expect(failing(error as Parameters<typeof failing>[0], null)).toBe(`Backups are failing since 2020-12-20 3:05 AM: ${reason}. Last good backup: none.`);
  }
  expect(failing("overdue", "2020-12-18T21:05:00.000Z")).toEndWith("Last good backup: 2020-12-18 3:05 PM.");
});

test("the disk warning is written in words at 80 percent", () => {
  const warning = (used_pct: number, warn: boolean) => view({ disk: { used_pct, warn } as AdminSystemResponse["disk"] }).filter((l) => l.startsWith("Warning"));
  expect(warning(79, false)).toEqual([]);
  expect(warning(80, true)).toEqual(["Warning: the disk is 80 percent full. Clear old logs and check the backups."]);
  expect(text({ disk: { used_pct: 80, warn: true } as AdminSystemResponse["disk"] })).toContain("80 percent used.");
});

test("unknown disk space is written as unknown", () => {
  expect(text({ disk: null, database_bytes: 2.5 * GIB })).toContain("Disk space: unknown. The service could not read it. Database 2.5 GiB.");
});

test("security events are sentences with names resolved", () => {
  const say = (e: Events[number], names: ReadonlyMap<number, string> | null = NAMES) => text({}, [e], names).split("M ").at(-1);
  const sentences = {
    enroll_no_match: "Sign-in refused: the student ID matched no account.",
    enroll_bad_code: "Sign-in refused for Person B: wrong or expired one-time code.",
    enroll_code_missing: "Sign-in refused for Person B: this account needs a one-time code.",
    enroll_rate_limited: "Sign-ins paused after too many attempts, for everyone.",
    browser_no_match: "Sign-in to the booking page refused: the student ID matched no account.",
    browser_code_missing: "Sign-in to the booking page refused for Person B: this account needs a one-time code.",
  };
  expect(Object.keys(SECURITY_EVENT_TEXT).sort()).toEqual([...SECURITY_EVENT_TYPES].sort());
  for (const type of SECURITY_EVENT_TYPES) {
    expect(say(event(type, { user_id: type === "enroll_no_match" ? null : 2, details: { scope: "service" } }))).toBe(sentences[type]);
  }
  expect(say(event("enroll_rate_limited", { details: { scope: "id" } }))).toBe("Sign-ins paused after too many attempts, for one student ID.");
  expect(say(event("enroll_rate_limited"))).toBe("Sign-ins paused after too many attempts.");
  // An account whose name was removed, one the list does not hold, and an event that names none.
  expect(say(event("enroll_bad_code", { user_id: 3 }), accountNames([[3, "Removed account"]]))).toBe("Sign-in refused for Removed account (account 3): wrong or expired one-time code.");
  expect(say(event("enroll_bad_code", { user_id: 9 }))).toBe("Sign-in refused for account 9: wrong or expired one-time code.");
  expect(say(event("enroll_bad_code"))).toBe("Sign-in refused for an unknown account: wrong or expired one-time code.");
  // A type this client does not know, or one named like a property of every object.
  expect(say(event("key_reused", { details: { note: "x".repeat(500) } }))).toBe("Unknown event: key_reused.");
  expect(say(event("constructor"))).toBe("Unknown event: constructor.");
});

test("events or names that could not be read are said, and the rest is still shown", () => {
  const unread = text({}, "Could not reach the lab service. Press r to try again.");
  expect(unread).toContain("2 in the last 24 hours, 1,204 in the last 30 days. The newest events could not be read. Could not reach the lab service. Press r to try again.");
  const unnamed = text({}, [event("enroll_bad_code", { user_id: 2 })], null);
  expect(unnamed).toContain("Names could not be read, so accounts are shown by number.");
  expect(unnamed).toContain("Sign-in refused for account 2:");
  expect(text({}, [event("enroll_no_match")], null)).not.toContain("Names could not be read");
});

test("no system line is wider than 75 columns", () => {
  const long = "0123456789".repeat(8);
  const names = new Map([[2, long.slice(0, 40) + "\n\u001b[31m" + long.slice(0, 34)]]);
  const versions = { service: long, engine: `${long.slice(0, 60)}\n\t`, model: long, upstream_model: `${long}\r\n${long}`, client_min: "999999999.999999999.999999999", client_recommended: "999999999.999999999.999999999" };
  const events = [event("enroll_bad_code", { user_id: 2 }), event("enroll_code_missing", { user_id: 2 }), event(`${long}\n${long}`)];
  for (const engine_failing_since of [null, "2020-12-20T19:59:00.000Z"]) {
    const lines = [
      ...view({ versions: versions as AdminSystemResponse["versions"], health: { engine_failing_since } as AdminSystemResponse["health"], disk: { free_bytes: 1e15, total_bytes: 9e15, used_pct: 88, warn: true } }, events, names),
      ...view({ disk: null }, long.repeat(3)),
    ];
    for (const line of lines) {
      expect(widthOf(line)).toBeLessThanOrEqual(75);
      expect(line).not.toMatch(/\p{Cc}/u);
    }
  }
});

test("PA-330: the first section lists the open alerts, who read them, and then the cleared ones at the time they cleared", () => {
  const section = (alerts: Alert[] | string) => {
    const lines = view({}, [], NAMES, alerts);
    for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(75);
    expect(lines[2]).toBe("Alerts");
    return lines.slice(3, lines.indexOf("Versions") - 1);
  };
  const read = { acknowledged_at: "2020-12-20T21:00:00.000Z" };
  expect(
    section([
      alert(4, "Backups are failing: the encryption tool failed."),
      alert(3, "The disk is 81 percent full.", { ...read, acknowledged_by: "Person B" }),
      alert(2, "Backups are failing: the backup folder could not be written.", { ...read, acknowledged_by: "Person B", cleared_at: "2020-12-20T05:30:00.000Z" }),
    ]),
  ).toEqual([
    "2020-12-20 2:59 PM   Backups are failing: the encryption tool failed.",
    "2020-12-20 2:59 PM   The disk is 81 percent full. (read by Person B)",
    "2020-12-19 11:30 PM  Cleared: Backups are failing: the backup folder could",
    "                     not be written.",
  ]);
  expect(section([alert(1, "The disk is 81 percent full.", read)])).toEqual(["2020-12-20 2:59 PM   The disk is 81 percent full. (read)"]);
  for (const name of ["W".repeat(80), "名".repeat(80), `${"W".repeat(40)}\n${"W".repeat(39)}`]) {
    const shown = section([alert(1, "The disk is 81 percent full.", { ...read, acknowledged_by: name })]);
    for (const l of shown) expect(l).not.toMatch(/\p{Cc}/u);
    expect(shown.length).toBeGreaterThan(2);
  }
  expect(section("Could not reach the lab service. Press r to try again.").join(" ")).toBe("The alerts could not be read. Could not reach the lab service. Press r to try again.");
});

test("PA-330: every open alert is listed, and the 5 newest cleared ones with the count of the rest", () => {
  const some = (n: number, from: number, o: Partial<Alert> = {}) => Array.from({ length: n }, (_, i) => alert(from + i, `Alert ${from + i}.`, o));
  const cleared = { cleared_at: "2020-12-20T20:59:00.000Z" };
  const section = (alerts: Alert[]) => {
    const lines = view({}, [], NAMES, alerts);
    return lines.slice(3, lines.indexOf("Versions") - 1).map((l) => l.replace(/^.* [AP]M +/, ""));
  };
  const five = ["Cleared: Alert 10.", "Cleared: Alert 11.", "Cleared: Alert 12.", "Cleared: Alert 13.", "Cleared: Alert 14."];
  expect(section([...some(7, 1), ...some(5, 10, cleared)])).toEqual([...some(7, 1).map((a) => a.text), ...five]);
  expect(section(some(8, 10, cleared))).toEqual([...five, "3 more cleared in the last 30 days."]);
});

test("the System screen draws its events and alerts in a terminal too narrow for their stamps, down to a width of 0", () => {
  try {
    for (const columns of [25, 10, 0]) {
      followColumns(() => columns);
      const lines = view({}, [event("enroll_bad_code", { user_id: 2 })], NAMES, [alert(1, "The disk is 81 percent full.")]);
      expect(lines.join(" ")).toContain("The disk is 81 percent");
    }
  } finally {
    followColumns();
  }
});

test("O-8: a version from an earlier reading, as with only the engine stopped, is named as of the last reading", () => {
  expect(text({ versions: { engine_from_last_reading: true } })).toContain("Engine 0.0.0-test at its last reading, model irl");
});

test("PA-423: a certificate, a backup state or a reason of a later release is called not known", () => {
  const NOT_KNOWN = "not known. The versions of this client and the lab service do not match. Start irl again, or run irl-update.";
  expect(text({ backup: { state: "unknown" } })).toContain(`Last backup: ${NOT_KNOWN}`);
  expect(text({ certificate: { state: "unknown" } })).toContain(`Certificate expiry: ${NOT_KNOWN}`);
  expect(text({ backup: { state: "failing", since: "2020-12-20T09:05:00.000Z", error: "unknown", last_ok_at: null } })).toContain("for a reason that this client does not know");
});
