import { expect, test } from "bun:test";
import type { SettingInfo } from "@irl/shared";
import { SHARING_CONSTRAINTS } from "../../../service/src/scheduler/setting-constraints";
import { SETTINGS, type SettingKey } from "../../../service/src/settings";
import { settingsCatalog } from "../../../service/src/settings-info";
import { allowedRange, CONSTRAINT_TEXT, confirmFor, formatSettingValue, isEditable, parseSettingInput, refusalText, settingInput, settingsView } from "../../src/view/settings";
import { rowTextWidth } from "../../src/view/table";
import { followColumns, widthOf } from "../../src/view/width";

const DEFAULTS = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default])) as Record<SettingKey, unknown>;
/** The capacity as a service before the seats sends it. */
const FIXED = (): SettingInfo => ({ ...setting("machine.capacity"), schema: { const: 1 } });
/** The service's catalog, as the RPC carries it. */
const catalog = (over: Partial<Record<SettingKey, unknown>> = {}): SettingInfo[] => JSON.parse(JSON.stringify(settingsCatalog({ ...DEFAULTS, ...over })));
const setting = (key: SettingKey, value: unknown = DEFAULTS[key]) => catalog({ [key]: value }).find((s) => s.key === key)!;
const view = (list: SettingInfo[], selected: string | null = null) => {
  const v = settingsView(list, selected);
  return { ...v, lines: v.rows.flatMap((r) => r.lines), row: (key: string) => v.rows.find((r) => r.key === key)!.lines.join("\n").replace(/ {2,}/g, "  ") };
};

test("values are written with their units, and a default is marked", () => {
  expect(formatSettingValue(setting("booking.daily_cap_minutes"))).toBe("300 minutes");
  expect(formatSettingValue(setting("booking.no_show_minutes", 1))).toBe("1 minute");
  expect(formatSettingValue(setting("retention.requests_days", 1000))).toBe("1,000 days");
  expect(formatSettingValue(setting("walk_up.booking_warning_minutes"))).toBe("5 and 1 minutes");
  expect(formatSettingValue(setting("walk_up.booking_warning_minutes", [10, 5, 1]))).toBe("10, 5 and 1 minutes");
  expect(formatSettingValue(setting("walk_up.booking_warning_minutes", [1]))).toBe("1 minute");
  expect(formatSettingValue(setting("walk_up.booking_warning_minutes", []))).toBe("none");
  expect(formatSettingValue(setting("client.min_version"))).toBe("none");
  expect(formatSettingValue(setting("client.min_version", "0.3.0"))).toBe("0.3.0");
  expect(formatSettingValue(setting("gateway.max_body_bytes"))).toBe("16,777,216 bytes (16 MiB)");
  expect(formatSettingValue(setting("gateway.max_body_bytes", 65536))).toBe("65,536 bytes (64 KiB)");
  expect(formatSettingValue(setting("notice.usage_rules_text", `First line.\n${"x".repeat(1228)}`))).toBe("1,240 characters: First line.");
  expect(formatSettingValue(setting("machine.capacity", 4))).toBe("4");
  expect(formatSettingValue(FIXED())).toBe("1 (fixed)");
  // O-3: a fixed value is not also marked as the default.
  expect(view([FIXED()]).row("machine.capacity")).toEndWith("  1 (fixed)");
  expect(view(catalog()).row("machine.capacity")).toEndWith("  1 (default)");

  const v = view(catalog({ "booking.daily_cap_minutes": 240 }), "booking.daily_cap_minutes");
  expect(v.row("booking.daily_cap_minutes")).toBe("Daily booking cap  240 minutes");
  expect(v.row("booking.horizon_days")).toEndWith("7 days (default)");
  expect(v.row("notice.recorded_text")).toEndWith("… (default)");
  expect(v.row("gateway.max_body_bytes")).toEndWith("16,777,216 bytes (16 MiB) (default)");
  expect(v.rows[0]).toEqual({ key: null, lines: ["Booking"] });
  expect(v.rows.filter((r) => r.key === null).slice(1).map((r) => r.lines)).toEqual(["Walk-up and queue", "Enrollment", "Requests", "Client", "Notice", "Retention", "Machine", "Dashboard"].map((g) => ["", g]));
  expect(v.detail).toEqual(["booking.daily_cap_minutes", "From 15 to 1,440 minutes.", "Default: 300 minutes."]);
  expect(settingsView([], null)).toEqual({ header: [], rows: [], detail: [] });
});

test("the allowed range comes from the schema", () => {
  expect(allowedRange(setting("booking.daily_cap_minutes"))).toBe("From 15 to 1,440 minutes.");
  expect(allowedRange(setting("gateway.max_body_bytes"))).toBe("From 65,536 to 67,108,864 bytes.");
  expect(allowedRange(setting("walk_up.booking_warning_minutes"))).toBe("Up to 3 values, each from 1 to 60 minutes. Write the largest first.");
  expect(allowedRange(setting("client.min_version"))).toBe("A version such as 0.3.0, or empty for none.");
  expect(allowedRange(setting("notice.recorded_text"))).toBe("Up to 4,000 characters.");
  expect(allowedRange(setting("machine.capacity"))).toBe("From 1 to 4.");
  expect(allowedRange({ ...FIXED(), schema: { type: "number", const: 1 } })).toBe("Fixed at 1.");
  expect(allowedRange({ ...setting("machine.capacity"), schema: {} })).toBeNull();
});

test("each constraint id has a sentence, and an unknown one falls back to the service's message", () => {
  const s = setting("booking.step_minutes");
  const refused = (details?: Record<string, unknown>) => refusalText(s, { message: "Not allowed.", details });
  for (const { id } of SHARING_CONSTRAINTS) expect(refused({ constraint: id })).toBe(CONSTRAINT_TEXT[id]!);
  expect(Object.keys(CONSTRAINT_TEXT).toSorted()).toEqual(SHARING_CONSTRAINTS.map((c) => c.id).toSorted());
  for (const id of ["not_known_here", "toString"]) expect(refused({ constraint: id })).toBe("Not allowed.");
  expect(refused()).toBe("Not allowed.");
  // A value out of range is refused with the key, and the range says what to write.
  expect(refused({ key: s.key })).toBe("Not allowed. From 1 to 1,440 minutes.");
});

test("lowering a retention period asks first and says older records are deleted at the next clean-up", () => {
  const s = setting("retention.requests_days");
  expect(confirmFor(s, 30, "0.3.0")).toBe("Keep request records for 30 days instead of 90? Older records are deleted at the next daily clean-up and cannot be recovered.");
  expect(confirmFor(s, 1, "0.3.0")).toStartWith("Keep request records for 1 day instead of 90?");
  expect(confirmFor(s, 90, "0.3.0")).toBeNull();
  expect(confirmFor(s, 120, "0.3.0")).toBeNull();
  expect(confirmFor(setting("booking.daily_cap_minutes"), 15, "0.3.0")).toBeNull();
});

test("raising the minimum client version asks first, and lowering it does not", () => {
  const asks = (from: string | null, to: string | null) => confirmFor(setting("client.min_version", from), to, "0.10.0");
  const question = "Require client version 0.10.0 or newer? Older clients stop working until they are updated.";
  expect(asks(null, "0.10.0")).toBe(question);
  // Compared as numbers, not as text.
  expect(asks("0.9.0", "0.10.0")).toBe(question);
  expect(asks("0.10.0", "0.9.0")).toBeNull();
  expect(asks("0.9.0", "0.9.0")).toBeNull();
  expect(asks("0.9.0", null)).toBeNull();
  expect(confirmFor(setting("client.recommended_version"), "9.0.0", "0.3.0")).toBeNull();
});

test("Review Focus 5: a minimum above this client's own version says the admin screens keep working", () => {
  expect(confirmFor(setting("client.min_version"), "0.4.0", "0.3.0")).toBe(
    "Require client version 0.4.0 or newer? Older clients stop working until they are updated. This client is version 0.3.0. It loses the model and its status, but the admin screens keep working, so you can lower the minimum again here.",
  );
});

test("a written text asks before the default replaces it, since no copy is kept", () => {
  const s = setting("notice.usage_rules_text", "Our rules.");
  expect(confirmFor(s, s.default, "0.3.0")).toBe("Replace this text with the default? The service keeps no copy of the text it has now.");
  expect(confirmFor(s, "Other rules.", "0.3.0")).toBeNull();
});

test("input is checked for format only, and a value out of range goes to the service", () => {
  const cap = setting("booking.daily_cap_minutes");
  for (const [text, value] of [["240", 240], [" 99999 ", 99999], ["1,440", 1440], ["16,777,216", 16777216]] as const) expect(parseSettingInput(cap, text)).toEqual({ ok: true, value });
  for (const text of ["", "1,5", "1.5", "-5", "5 minutes", "0x10", "1e3"]) expect([text, parseSettingInput(cap, text)]).toEqual([text, { ok: false, message: "Write a whole number, such as 300." }]);
  const list = setting("walk_up.booking_warning_minutes");
  for (const [text, value] of [["5, 1", [5, 1]], ["1,5", [1, 5]], ["", []], ["90", [90]]] as const) expect(parseSettingInput(list, text)).toEqual({ ok: true, value: [...value] });
  for (const text of ["5,", "5 1", "5 and 1"]) expect(parseSettingInput(list, text)).toEqual({ ok: false, message: "Write whole numbers with commas between them, such as 5, 1, or leave it empty for none." });
  const version = setting("client.min_version");
  expect(parseSettingInput(version, " 0.4.0 ")).toEqual({ ok: true, value: "0.4.0" });
  expect(parseSettingInput(version, "  ")).toEqual({ ok: true, value: null });
  for (const text of ["0.4", "v0.4.0", "none"]) expect(parseSettingInput(version, text)).toEqual({ ok: false, message: "Write a version such as 0.3.0, or leave it empty for none." });
  const notice = setting("notice.recorded_text");
  expect(parseSettingInput(notice, " Two\nlines. ")).toEqual({ ok: true, value: " Two\nlines. " });
  expect(parseSettingInput(notice, " \n")).toEqual({ ok: false, message: "Write a text. It cannot be empty." });
});

test("a price is written in dollars, accepts decimals, and empty means not set", () => {
  const price = (value: unknown) => setting("dashboard.price_per_million_tokens", value);
  for (const [value, text] of [[null, "not set"], [0, "$0.00"], [0.5, "$0.50"], [0.145, "$0.145"], [0.00001, "$0.00001"], [12, "$12.00"], [1000, "$1,000.00"]] as const) {
    expect(formatSettingValue(price(value))).toBe(text);
  }
  expect(allowedRange(price(null))).toBe("From $0 to $1,000, or empty for not set.");
  expect(allowedRange(setting("dashboard.price_per_kwh"))).toBe("From $0 to $10, or empty for not set.");
  for (const [text, value] of [["0.145", 0.145], [" 3 ", 3], ["0", 0], ["5000", 5000], ["", null], ["  ", null]] as const) expect(parseSettingInput(price(1), text)).toEqual({ ok: true, value });
  // A comma may be meant as a decimal point, so "0,145" must not become 145.
  for (const text of ["0,145", "1,000", "-1", ".5", "5.", "1e3", "$1", "free", "9".repeat(400)]) {
    expect([text, parseSettingInput(price(1), text)]).toEqual([text, { ok: false, message: "Write a price in dollars such as 0.50, or leave it empty for not set." }]);
  }
  const v = view(catalog({ "dashboard.price_per_kwh": 0.145 }), "dashboard.price_per_kwh");
  expect(v.row("dashboard.price_per_kwh")).toBe("Electricity, price per kilowatt-hour  $0.145");
  expect(v.row("dashboard.price_per_million_tokens")).toBe("Paid service, price per 1M tokens  not set (default)");
  expect(v.detail).toEqual(["dashboard.price_per_kwh", "From $0 to $10, or empty for not set.", "Default: not set."]);
});

test("every prefilled value reads back unchanged", () => {
  const changed = { "client.min_version": "0.3.0", "walk_up.booking_warning_minutes": [], "notice.recorded_text": " Two\nlines, 1,000 words. ", "retention.audit_days": 3650, "dashboard.price_per_million_tokens": 0.0000001, "dashboard.price_per_kwh": 0 };
  const prices = [0.145, 1000, 0.1 + 0.2].map((p) => setting("dashboard.price_per_million_tokens", p));
  for (const s of [...catalog(), ...catalog(changed), ...prices]) expect([s.key, parseSettingInput(s, settingInput(s))]).toEqual([s.key, { ok: true, value: s.value }]);
});

test("no settings line is wider than 75 columns", () => {
  const list = catalog({ "gateway.max_body_bytes": 67108863, "notice.recorded_text": "W\tW\n".repeat(900), "notice.usage_rules_text": "名".repeat(4000) });
  const long = list.map((s) => ({ ...s, label: "W".repeat(40) }));
  for (const l of [list, long]) {
    for (const s of l) {
      const v = view(l, s.key);
      for (const line of v.lines) expect(widthOf(line)).toBeLessThanOrEqual(rowTextWidth());
      for (const line of v.detail) {
        expect(widthOf(line)).toBeLessThanOrEqual(75);
        expect(line).not.toMatch(/\p{Cc}/u);
      }
    }
  }
});

test("in a narrow terminal a value is not cut below its own width: the row grows, and the terminal wraps it", () => {
  try {
    for (const columns of [60, 50, 30]) {
      followColumns(() => columns);
      const v = view(catalog());
      expect(v.row("gateway.max_body_bytes")).toEndWith("  16,777,216 bytes (16 MiB) (default)");
      expect(v.row("booking.step_minutes")).toEndWith("  15 minutes (default)");
      // A text is cut only to the width the other values already give the row.
      const width = Math.max(...v.rows.filter((r) => r.key !== null).map((r) => widthOf(r.lines[0]!)));
      const notice = v.rows.find((r) => r.key === "notice.recorded_text")!.lines[0]!;
      expect(widthOf(notice)).toBe(width);
      expect(notice).toMatch(/  \d+ characters: \S.*… \(default\)$/);
    }
  } finally {
    followColumns();
  }
});

test("PA-423: a setting of a later release's kind is shown and not edited", () => {
  const odd = (over: Partial<SettingInfo>): SettingInfo => ({ ...setting("booking.no_show_minutes"), ...over });
  expect(catalog().filter((s) => !isEditable(s))).toEqual([]);
  for (const s of [odd({ unit: null, value: true, schema: { type: "boolean" } }), odd({ unit: null, value: { days: [1, 2] }, schema: { type: "object" } }), odd({ unit: "dollars", value: 1, schema: {} })]) {
    expect(isEditable(s)).toBe(false);
    expect(allowedRange(s)).toBeNull();
  }
  // Kinds that can be edited, with a range that this client finds or leaves out.
  const range = { minimum: 1, maximum: 9 };
  for (const [s, allowed] of [
    [odd({ unit: "dollars", schema: { type: "number", ...range } }), "From $1 to $9."],
    [odd({ unit: "dollars", schema: { anyOf: [{ type: "integer", ...range }, { type: "null" }] } }), "From $1 to $9, or empty for not set."],
    [odd({ unit: "dollars", schema: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] } }), null],
    [odd({ schema: { type: "array", maxItems: 3, items: { type: "integer" } } }), null],
    [odd({ schema: { type: "array", items: { type: "integer", ...range } } }), null],
    [odd({ schema: { type: "integer", minimum: 1 } }), null],
  ] as const) {
    expect(isEditable(s)).toBe(true);
    expect(allowedRange(s)).toBe(allowed);
  }
  expect(formatSettingValue(odd({ unit: null, value: { days: [1, 2] }, schema: { type: "object" } }))).toBe('{"days":[1,2]}');
  expect(formatSettingValue(odd({ unit: null, value: ["mon", "tue"], schema: { type: "array" } }))).toBe('["mon","tue"]');
  expect(formatSettingValue(odd({ unit: null, value: true, schema: { type: "boolean" } }))).toBe("true");
});

test("D-66: whom to ask for help is a text that can be empty, and an empty one is none", () => {
  const s = setting("support.contact");
  expect([formatSettingValue(s), settingInput(s), allowedRange(s), isEditable(s)]).toEqual(["none", "", "One line, or empty for none.", true]);
  expect(parseSettingInput(s, "  ")).toEqual({ ok: true, value: null });
  expect(parseSettingInput(s, " Person C, front desk\n")).toEqual({ ok: true, value: "Person C, front desk" });
  expect(confirmFor(setting("support.contact", "Person C"), null, "0.9.0")).toBeNull();
  // The other texts still cannot be empty.
  expect(parseSettingInput(setting("notice.recorded_text"), " ")).toMatchObject({ ok: false });
});
