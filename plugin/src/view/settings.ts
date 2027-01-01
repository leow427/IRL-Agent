import type { SettingInfo } from "@irl/shared";
import { MISMATCH } from "./greeting";
import { screenTextWidth } from "./profile";
import { type AdminListRow, rowTextWidth, table } from "./table";
import { fitLine, widthOf, wrapText } from "./width";

/** The parts of a setting's JSON Schema that the screen reads. */
type Schema = { type?: string; const?: unknown; minimum?: number; maximum?: number; maxLength?: number; maxItems?: number; items?: Schema; anyOf?: Schema[]; description?: string };

const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
/** "1 minute", "300 minutes", or the number alone. */
const withUnit = (n: number, unit: string | null) => (unit === null ? num(n) : `${num(n)} ${n === 1 ? unit.replace(/s$/, "") : unit}`);

/** Every decimal a number has, and never an exponent, so a small price does not read as zero. */
const decimals = (n: number, options?: Intl.NumberFormatOptions) => n.toLocaleString("en-US", { maximumFractionDigits: 100, ...options });

function bytes(n: number): string {
  const [size, unit] = n >= 1024 * 1024 ? [n / 1024 / 1024, "MiB"] : [n / 1024, "KiB"];
  return `${withUnit(n, "bytes")} (${num(size)} ${unit})`;
}

const number = (s?: Schema) => s?.type === "integer" || s?.type === "number";

/** Whether this client knows how the setting is written. One of a later release may hold another kind of value (PA-423). */
export function isEditable({ unit, schema }: SettingInfo): boolean {
  const s = schema as Schema;
  return unit === "text" || unit === "version" || (unit === "dollars" && !!s.anyOf?.some(number)) || number(s) || (s.type === "array" && number(s.items));
}

/** A setting's value in words, on one line. A text starts with its length, which a cut keeps. */
export function formatSettingValue({ value, unit, schema }: SettingInfo): string {
  if (value === null) return unit === "dollars" ? "not set" : "none";
  if ("const" in schema) return `${value} (fixed)`;
  if (typeof value === "object" && !(Array.isArray(value) && value.every((v) => typeof v === "number"))) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length < 2) return value.length === 0 ? "none" : withUnit(value[0], unit);
    return `${value.slice(0, -1).map(num).join(", ")} and ${num(value.at(-1))} ${unit}`;
  }
  if (unit === "text") return `${withUnit(String(value).length, "characters")}: ${String(value).split("\n")[0]}`;
  if (typeof value !== "number") return String(value);
  if (unit === "dollars") return `$${decimals(value, { minimumFractionDigits: 2 })}`;
  return unit === "bytes" ? bytes(value) : withUnit(value, unit);
}

/** What the service takes for a setting, from its schema, or null when the schema does not say. */
export function allowedRange(setting: SettingInfo): string | null {
  if (!isEditable(setting)) return null;
  const { unit } = setting;
  const s = setting.schema as Schema;
  const range = (r: Schema) => (r.minimum === undefined || r.maximum === undefined ? null : `${num(r.minimum)} to ${withUnit(r.maximum, unit)}`);
  if (unit === "version") return "A version such as 0.3.0, or empty for none.";
  if (unit === "dollars") {
    const { minimum, maximum } = s.anyOf?.find(number) ?? s;
    return minimum === undefined || maximum === undefined ? null : `From $${num(minimum)} to $${num(maximum)}${s.anyOf ? ", or empty for not set" : ""}.`;
  }
  // The contact (D-66) is the one text that can be empty.
  if (unit === "text" && s.anyOf) return "One line, or empty for none.";
  if (s.const !== undefined) return `Fixed at ${s.const}.`;
  if (s.maxLength !== undefined) return `Up to ${num(s.maxLength)} characters.`;
  const allowed = range(s.items ?? s);
  if (allowed === null || (s.items && s.maxItems === undefined)) return null;
  return s.items ? [`Up to ${s.maxItems} values, each from ${allowed}.`, s.description].filter(Boolean).join(" ") : `From ${allowed}.`;
}

/** A setting's value as the admin edits it, which `parseSettingInput` reads back unchanged. */
export function settingInput({ value }: SettingInfo): string {
  if (value === null) return "";
  if (typeof value === "number") return decimals(value, { useGrouping: false });
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** Reads what the admin wrote. Only its format is checked: the ranges and the rules between settings are the service's. */
export function parseSettingInput({ unit, schema }: SettingInfo, text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  const typed = text.trim();
  if (unit === "text" && (schema as Schema).anyOf) return { ok: true, value: typed === "" ? null : typed };
  if (unit === "text") return typed === "" ? { ok: false, message: "Write a text. It cannot be empty." } : { ok: true, value: text };
  if (unit === "version") {
    if (typed === "") return { ok: true, value: null };
    return /^\d+\.\d+\.\d+$/.test(typed) ? { ok: true, value: typed } : { ok: false, message: "Write a version such as 0.3.0, or leave it empty for none." };
  }
  if (unit === "dollars") {
    if (typed === "") return { ok: true, value: null };
    // No commas: "0,145" may mean a decimal. The digits are bounded, because JSON carries Infinity as null, "not set".
    if (/^\d{1,9}(\.\d+)?$/.test(typed)) return { ok: true, value: Number(typed) };
    return { ok: false, message: "Write a price in dollars such as 0.50, or leave it empty for not set." };
  }
  if (schema.type === "array") {
    const parts = typed === "" ? [] : typed.split(",").map((p) => p.trim());
    if (parts.every((p) => /^\d+$/.test(p))) return { ok: true, value: parts.map(Number) };
    return { ok: false, message: "Write whole numbers with commas between them, such as 5, 1, or leave it empty for none." };
  }
  if (/^(\d+|\d{1,3}(,\d{3})+)$/.test(typed)) return { ok: true, value: Number(typed.replaceAll(",", "")) };
  return { ok: false, message: "Write a whole number, such as 300." };
}

/** PA-218: the question before a change that deletes records or a text, or that stops older clients, or null. */
export function confirmFor(s: SettingInfo, value: unknown, ownVersion: string): string | null {
  if (s.key.startsWith("retention.") && (value as number) < (s.value as number)) {
    const what = s.label[0]!.toLowerCase() + s.label.slice(1).replace(/ kept$/, "");
    return `Keep ${what} for ${withUnit(value as number, "days")} instead of ${num(s.value as number)}? Older records are deleted at the next daily clean-up and cannot be recovered.`;
  }
  if (s.key === "client.min_version" && typeof value === "string" && (s.value === null || Bun.semver.order(value, s.value as string) > 0)) {
    const question = `Require client version ${value} or newer? Older clients stop working until they are updated.`;
    if (Bun.semver.order(value, ownVersion) <= 0) return question;
    return `${question} This client is version ${ownVersion}. It loses the model and its status, but the admin screens keep working, so you can lower the minimum again here.`;
  }
  // The audit log holds only the length of a text (PA-80).
  if (s.unit === "text" && value !== null && value === s.default) return "Replace this text with the default? The service keeps no copy of the text it has now.";
  return null;
}

/** The service's rules between settings, by the `constraint` of its refusal. */
export const CONSTRAINT_TEXT: Record<string, string> = {
  still_there_lead_before_quiet_release: "The still-there card must come before the quiet release. Make its lead time shorter than the quiet release time.",
  quiet_release_within_hold: "The quiet release time cannot be longer than the quiet hold time. Change the other value first.",
  handover_grace_within_no_show: "The handover grace must be shorter than the no-show time.",
  step_divides_day: "The booking step must divide a day evenly, for example 5, 10, 15, 30 or 60 minutes.",
  step_divides_cap: "The daily cap must be a whole number of booking steps.",
};

/** Why the service refused a value: the rule it breaks, or the service's message, with the range when the value is outside it. */
export function refusalText(s: SettingInfo, r: { message: string; details?: Record<string, unknown> }): string {
  const constraint = String(r.details?.constraint);
  if (Object.hasOwn(CONSTRAINT_TEXT, constraint)) return CONSTRAINT_TEXT[constraint]!;
  const range = r.details?.key === s.key ? allowedRange(s) : null;
  return range === null ? r.message : `${r.message} ${range}`;
}

/** The question before a change, what is said when it cannot be shown, and the refusal of a text changed meanwhile. */
export const SETTINGS_COPY = {
  confirmTitle: "Change this setting?",
  confirmButtons: ["Change it", "Keep it"],
  notEditable: `This client cannot change this setting. ${MISMATCH}`,
  interrupted: "The setting was not changed, because the question about it could not be shown. Try again.",
  /** For a text discarded while its change was on its way. */
  savedAnyway: "The text was sent before you discarded it, and it is saved.",
  refusedAnyway: (why: string) => `The text was sent before you discarded it, and it was not saved: ${why}`,
  changed: "Another admin changed this text since you opened it. Save again to replace it with yours, or press Escape to leave yours and see it.",
};

/** The columns a label takes at most. */
const LABEL_WIDTH = 40;
const DEFAULT_MARK = " (default)";

/**
 * The Settings screen of `/admin` (section 10.2): the settings under their groups, in the catalog's order, each with its
 * value and whether that is the default. The detail has the selected setting's key, what it can be and its default.
 */
export function settingsView(catalog: SettingInfo[], selectedKey: string | null): { header: string[]; rows: AdminListRow<string>[]; detail: string[] } {
  const labels = Math.min(LABEL_WIDTH, Math.max(0, ...catalog.map((s) => widthOf(s.label))));
  const mark = (s: SettingInfo) => (Bun.deepEquals(s.value, s.default) && !("const" in s.schema) ? DEFAULT_MARK : "");
  // A value other than a text keeps its own width: in a narrow terminal the row grows, and the terminal wraps it. A text is
  // cut to the row's width, which those values set. A fixed value is always the default, and says so as "fixed" (O-3).
  const plain = catalog.filter((s) => s.unit !== "text").map((s) => widthOf(formatSettingValue(s) + mark(s)));
  const width = Math.max(rowTextWidth(), labels + 2 + Math.max(0, ...plain));
  const room = width - labels - 2;
  const values = catalog.map((s) => (s.unit === "text" ? fitLine(formatSettingValue(s), Math.max(1, room - mark(s).length)) : formatSettingValue(s)) + mark(s));
  const [, ...lines] = table([{ title: "", width: labels }, { title: "", width: "rest" }], catalog.map((s, i) => [s.label, values[i]!]), width);
  const rows = catalog.flatMap((s, i): AdminListRow<string>[] => [
    ...(s.group === catalog[i - 1]?.group ? [] : [{ key: null, lines: i === 0 ? [s.group] : ["", s.group] }]),
    { key: s.key, lines: [lines[i]!] },
  ]);
  const s = catalog.find((x) => x.key === selectedKey);
  if (s === undefined) return { header: [], rows, detail: [] };
  const defaultValue = `Default: ${formatSettingValue({ ...s, value: s.default })}`;
  return {
    header: [],
    rows,
    detail: [s.key, ...wrapText(allowedRange(s) ?? "", screenTextWidth()), fitLine(s.unit === "text" ? defaultValue : `${defaultValue}.`, screenTextWidth())].filter(Boolean),
  };
}
