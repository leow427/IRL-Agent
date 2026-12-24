import type { AdminViewersResponse } from "@irl/shared";
import { accountNames } from "./admin";
import { formatStamp } from "./devices";
import { QUESTION_NAME_WIDTH } from "./people";
import { dialogTextWidth, screenTextWidth } from "./profile";
import { type AdminListRow, type Column, rowTextWidth, table } from "./table";
import { labDay } from "./time";
import { cutName, wrapText } from "./width";

const COLUMNS: Column[] = [
  { title: "Viewer", width: "rest" },
  { title: "Last visit", width: 10 },
  { title: "Browsers", width: 8, align: "right" },
  { title: "Unused link", width: 22 },
];
/** The room for a name in its column. */
const NAME_WIDTH = 27;

/** The viewers' names by id, two of one name told apart. */
export const viewerNames = (viewers: AdminViewersResponse["viewers"], max?: number) => accountNames(viewers.map((v) => [v.id, v.name]), max, "viewer");

/**
 * The Viewers screen of `/admin` (PA-237): who may open the managers' dashboard (D-58), in the service's order. `tz` is
 * null without a status, which names the lab's zone. The detail has the viewer's whole name.
 */
export function viewersView(
  { viewers, notice_is_default }: AdminViewersResponse,
  o: { tz: string | null },
): { header: string[]; rows: AdminListRow<number>[]; detail(id: number): string[] } {
  const day = (iso: string) => labDay(Date.parse(iso), o.tz ?? "UTC");
  const names = viewerNames(viewers, NAME_WIDTH);
  const [heading, ...lines] = table(
    COLUMNS,
    viewers.map((v) => [
      names.get(v.id)!,
      v.last_visit_at === null ? "never" : day(v.last_visit_at),
      String(v.browsers),
      v.link_expires_at === null ? "none" : `works until ${day(v.link_expires_at)}`,
    ]),
    rowTextWidth(),
  );
  return {
    header: [
      "The managers' web dashboard shows who uses the machine, when and for which project.",
      ...(notice_is_default
        ? []
        : ["The staff notice is not the default text. Check that it says that the lab's managers can see these records, before you send a link. /notice shows it."]),
      ...(viewers.length === 0
        ? ["", "No viewers yet. Press a to add one."]
        : [o.tz === null ? "Days are in UTC." : `Days are in the lab's zone, ${o.tz}.`, "Browsers: how many are signed in now.", "", `  ${heading}`]),
    ].flatMap((l) => wrapText(l, screenTextWidth())),
    rows: viewers.map((v, i) => ({ key: v.id, lines: [lines[i]!] })),
    detail(id) {
      const v = viewers.find((x) => x.id === id);
      return v === undefined ? [] : wrapText(`${cutName(v.name, Infinity)} was added on ${day(v.created_at)}.`, screenTextWidth());
    },
  };
}

/** The hosts of `LOOPBACK` in `@irl/shared`, from which the TUI part imports nothing at runtime. */
const THIS_COMPUTER = /^(127\.0\.0\.1|localhost|\[::1\])$/;

const cut = (name: string) => cutName(name, QUESTION_NAME_WIDTH);

/**
 * The link, shown once, in lines of a large dialog. The link itself is never wrapped here, because a selection would
 * copy the break: the renderer wraps it, and copies it whole. `tz` is null without a status, which names the lab's zone.
 */
export const linkShown = (name: string, link: string, expiresAt: number, tz: string | null): { before: string[]; link: string; after: string[] } => ({
  before: wrapText(`Link for ${cut(name)}. It works once, until ${formatStamp(expiresAt, tz ?? "UTC")}${tz === null ? " UTC" : ""}. Send it only to them.`, dialogTextWidth()),
  link,
  after: [
    "It is not shown again.",
    // A client that reaches the service through a port forward gets a link with a local address.
    ...(THIS_COMPUTER.test(new URL(link).hostname) ? wrapText("This address works only on this computer. Someone on another computer cannot open it.", dialogTextWidth()) : []),
  ],
});

/** The question before a new link, or null when it changes nothing that exists. */
export function newLinkConfirm(name: string, o: { unusedLink: boolean; browsers: number }): string | null {
  if (!o.unusedLink && o.browsers === 0) return null;
  const n = cut(name);
  return [
    `Make a new link for ${n}?`,
    ...(o.unusedLink ? ["The earlier unused link stops working."] : []),
    ...(o.browsers > 0
      ? [`Browsers that are signed in stay signed in. If ${n} says the last link did not work, someone else may have used it. Then remove them and add them again.`]
      : []),
  ].join(" ");
}

export const removeViewerConfirm = (name: string): string =>
  `Remove ${cut(name)}? Every browser of theirs is signed out at once, and any unused link stops working.`;

/** The other words of the Viewers screen. */
export const VIEWERS_COPY = {
  addName: { title: "Add a viewer", description: "The name of the manager who gets the link: 1 to 80 characters." },
  linkTitle: "Dashboard link",
  linkButtons: ["Close"],
  linkHidden: "The link was not shown, because another dialog is open. Press c to make a new one.",
  newLinkTitle: "Make a new link?",
  newLinkButtons: ["Make a new link", "Not now"],
  removeTitle: "Remove this viewer?",
  removeButtons: (name: string) => [`Keep ${cutName(name, 14)}`, `Remove ${cutName(name, 14)}`],
};
