import type { AdminReport, AdminReportsResponse, UsageResponse } from "@irl/shared";
import type { CardText } from "./cards";
import { formatStamp } from "./devices";
import { screenTextWidth } from "./profile";
import { type AdminListRow, type Column, rowTextWidth, table } from "./table";
import { plural } from "./time";
import { cutName, wrapText } from "./width";

/**
 * The most characters a report's text holds. A copy of `REPORT_TEXT_MAX`: the TUI part imports nothing from `@irl/shared`
 * at runtime, and a test keeps the two equal.
 */
export const REPORT_LIMIT = 4000;

const wrapAll = (text: string) => text.split("\n").flatMap((l) => wrapText(l, screenTextWidth()));
/** Whom to ask for help. `contact` is the lab's setting, null when it names nobody. */
const askLine = (contact: string | null) => (contact === null ? "For help, ask an admin of the lab." : `For help, ask: ${contact}`);

const NOTE =
  "Write what you did, what happened and what you expected, or what you need help with. Admins read it, so leave out code, prompts and passwords. Nothing is sent yet: next you see everything that is sent.";

/** The words of `/report`. */
export const REPORT_COPY = {
  title: "Report a problem or ask for help",
  note: (contact: string | null) => `${NOTE} ${askLine(contact)}`,
  keys: "Ctrl+S: next · Escape: stop",
  empty: "Write your problem or your question first.",
  tooLong: (chars: number) => `A report holds at most ${REPORT_LIMIT.toLocaleString("en-US")} characters. This one has ${chars.toLocaleString("en-US")}.`,
  sent: "Your report was sent. Thank you.",
  discard: { title: "Discard your report?", lines: ["It was not sent."], buttons: ["Discard", "Keep it"] } satisfies CardText,
};

/** A report before it is sent. `contact` is whom the lab names for help, and `failure` why the last try failed. */
export type ReportDraft = { text: string; details: string; contact: string | null; failure: string | null; sending: boolean };

/** What `/report` shows before anything is sent: the text and the details, whole and as they are sent. */
export const reportPreview = (r: ReportDraft): string[] => [
  "This is everything that is sent",
  "",
  ...wrapAll(r.text),
  "",
  ...wrapAll(r.details),
  "",
  ...wrapAll(
    r.failure === null
      ? "The workstation keeps the report and your name for the admins. An admin can also get the report by email, without your name, through the company Formspree. /records shows your reports."
      : `The report was not sent. ${r.failure}`,
  ),
  ...wrapAll(askLine(r.contact)),
  "",
  r.sending ? "Sending…" : "s: send · Escape: change the text",
];

/** The reports of a person in `/records`, newest first. The saved file has their details too. */
export const ownReports = (reports: UsageResponse["reports"], tz: string): string[] =>
  reports.length === 0
    ? ["  You have sent none."]
    : reports.flatMap((r) => [`  ${formatStamp(Date.parse(r.created_at), tz)} · ${r.done_at === null ? "open" : "done"}`, ...r.text.split("\n").flatMap((l) => wrapText(l, screenTextWidth() - 4)).map((l) => `    ${l}`)]);

const COLUMNS: Column[] = [
  { title: "Sent", width: 19 },
  { title: "From", width: 16 },
  { title: "State", width: 5 },
  { title: "Report", width: "rest" },
];

const zoneLine = (tz: string | null) => (tz === null ? "Times are in UTC." : `Times are in the lab's zone, ${tz}.`);

/** The Problem reports screen of `/admin` (D-66), in the service's order: the open ones first. `tz` is null without a status, which names the lab's zone. */
export function reportsView({ reports }: AdminReportsResponse, tz: string | null): { header: string[]; rows: AdminListRow<number>[] } {
  const [heading, ...lines] = table(
    COLUMNS,
    reports.map((r) => [formatStamp(Date.parse(r.created_at), tz ?? "UTC"), cutName(r.display_name, 16), r.done_at === null ? "open" : "done", r.text.split("\n")[0]!]),
    rowTextWidth(),
  );
  const open = reports.filter((r) => r.done_at === null).length;
  return {
    header: reports.length === 0 ? ["No problem reports."] : [`${plural(open, "report")} open. ${zoneLine(tz)}`, "", `  ${heading}`],
    rows: reports.map((r, i) => ({ key: r.id, lines: [lines[i]!] })),
  };
}

/** One report, whole. */
export const reportLines = (r: AdminReport, tz: string | null): string[] => [
  ...wrapAll(`Report ${r.id} · ${cutName(r.display_name, 60)} · ${formatStamp(Date.parse(r.created_at), tz ?? "UTC")} · ${r.done_at === null ? "open" : "done"}`),
  zoneLine(tz),
  "",
  ...wrapAll(r.text),
  "",
  ...wrapAll(r.details),
];

/** The words of the admin screens. */
export const REPORTS_COPY = {
  gone: "This report was deleted.",
  deleteTitle: "Delete this report?",
  deleteQuestion: (name: string) => `Delete the report of ${cutName(name, 40)}? It cannot be recovered. It also leaves their /records. A copy that was sent by email stays there.`,
  deleteButtons: ["Keep it", "Delete it"],
};
