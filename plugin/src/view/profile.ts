import type { ProfileResponse } from "../core/replies";
import type { CardText } from "./cards";
import { formatDay, formatLocalTime } from "./time";
import { cutName, textWidth, wrapText } from "./width";

/**
 * The columns of text in a large dialog: OpenCode draws it 88 columns wide but at most the terminal's width less 2, and
 * the card pads 2 columns on each side. At most 74, its width at 80 columns.
 */
export const dialogTextWidth = (): number => textWidth(74, 6);
/**
 * The text width of a medium dialog: OpenCode draws it 60 columns wide but at most the terminal's width less 2, and the
 * card pads 2 columns on each side.
 */
export const choiceTextWidth = (): number => textWidth(56, 6);
/**
 * The columns of text on a screen: inside its padding of two on each side, less the column of the scrollbox's vertical
 * bar. OpenTUI 0.9.13 shows that bar as soon as the text overflows, one column wide and not drawn over the text, and it
 * is kept as the only sign that a long profile scrolls. At most 75, the width at 80 columns.
 */
export const screenTextWidth = (): number => textWidth(75, 5);
/** shortcut: two very long, wholly different profiles are shown as all removed then all added, past this many cells. */
const MAX_DIFF_CELLS = 4_000_000;
/** How the service names the device of an own edit once that device is removed. */
const REMOVED_DEVICE = "a removed device";

/** The project picker (section 11.4, PA-84). */
export const PROJECT_PICKER = { title: "Which IRL project is this folder for?", none: "Not an IRL project" } as const;
/** A save refused with `profile_changed`: another device or an admin changed the profile since it was shown. */
export const PROFILE_CHANGED = "Your profile changed elsewhere, so it was not saved.";
/** What the editor says then (PA-426). `change` names who changed the profile and when. */
export const changedElsewhere = (change: string | null): string =>
  ["Not saved: the profile was changed elsewhere.", ...(change === null ? [] : [change]), "Your text is still here. Save again to replace that change with it."].join(" ");
/**
 * PA-81: the most characters a profile holds, counted as the service counts them. A copy of the service's
 * `PROFILE_MAX_CHARS`: the TUI part imports nothing from `@irl/shared` at runtime, and a test keeps the two equal.
 */
export const PROFILE_LIMIT = 8000;
/** A profile too long to save, checked before it is sent. */
export const tooLong = (chars: number): string =>
  `A profile holds at most ${PROFILE_LIMIT.toLocaleString("en-US")} characters. This one has ${chars.toLocaleString("en-US")}.`;

/** Who changed a profile and when, as the service reports it. */
export type ProfileChange = Pick<ProfileResponse, "updated_at" | "updated_by" | "updated_by_device">;
/** The copy the person accepted, which the agent receives, with the change that made it. */
export type AcceptedProfile = { digest: string; body: string } & ProfileChange;

/** Every line that differs, `- ` for a removed line and `+ ` for an added one. */
function diffLines(oldBody: string, newBody: string): string[] {
  const a = oldBody === "" ? [] : oldBody.split("\n");
  const b = newBody === "" ? [] : newBody.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) endA--, endB--;
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const out: string[] = [];
  if (x.length * y.length > MAX_DIFF_CELLS) {
    out.push(...x.map((l) => `- ${l}`), ...y.map((l) => `+ ${l}`));
  } else {
    // The longest common subsequence of the lines that differ, from the end.
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) i++, j++;
      else if (j >= y.length || (i < x.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) out.push(`- ${x[i++]}`);
      else out.push(`+ ${y[j++]}`);
    }
  }
  return out;
}

const isOwnEdit = (p: ProfileChange) => p.updated_by === "self" && p.updated_by_device !== null && p.updated_by_device !== REMOVED_DEVICE;

/**
 * Who made the profile's last change and when, in lab time, or null when the account has no profile. `format` writes
 * the time, by default as "Wed 2 at 9:00 AM". `zone` is null without a status, which names the lab's zone.
 */
export function changeLine(p: ProfileChange, zone: string | null, format?: (ms: number) => string): string | null {
  if (p.updated_at === null) return null;
  const ms = Date.parse(p.updated_at);
  const tz = zone ?? "UTC";
  const when = format ? format(ms) : `${formatDay(ms, tz)} at ${formatLocalTime(ms, tz)}${zone === null ? " UTC" : ""}`;
  if (p.updated_by === "admin") return `Changed by an admin on ${when}.`;
  if (p.updated_by === "unknown" || p.updated_by === null) return `Changed on ${when}.`;
  if (!isOwnEdit(p)) return `Changed from a device since removed, on ${when}.`;
  return `Changed from your device ${cutName(p.updated_by_device!, 30)} on ${when}.`;
}

const wrapAll = (lines: string[], width: number) => lines.flatMap((l) => wrapText(l, width));

/**
 * The rows of text a large dialog has room for on a terminal of `rows` rows. OpenCode places a dialog a quarter of the
 * height down, with a row of padding at its top, and a card takes its title, a blank row, a blank row, its buttons and a
 * row of padding at its bottom.
 */
export const dialogTextRows = (rows: number): number => rows - Math.ceil(rows / 4) - 6;

/** A diff line wrapped to the dialog, its continuation rows set under its text, after the `+ ` or `- ` marker. */
const wrapDiffLine = (line: string): string[] =>
  wrapText(line.slice(2), dialogTextWidth() - 2).map((row, i) => (i === 0 ? line.slice(0, 2) : "  ") + row);

/** The line that says the change scrolls, shown when it does not fit the dialog. */
export const SCROLL_HINT = "Up and Down scroll the change.";

/**
 * Section 9.7 and PA-82: the dialog that asks the person to accept a changed profile, with the whole change as a diff
 * in a scrolling area. On a terminal of `rows` rows, the area is as tall as fits with the buttons still on screen, and
 * a change that does not fit adds `SCROLL_HINT`.
 */
export function acceptanceText(accepted: string | null, p: ProfileResponse, tz: string | null, rows = Number.POSITIVE_INFINITY): CardText {
  const change = changeLine(p, tz);
  const header = wrapAll(
    [
      ...(change === null ? [] : [change]),
      ...(isOwnEdit(p) ? ["Your agent gets it only after you accept it.", "If you did not make this change, remove that device with /devices."] : []),
    ],
    dialogTextWidth(),
  );
  const diff = diffLines(accepted ?? "", p.body).flatMap(wrapDiffLine);
  // The blank row after the header separates it from the diff. No height given, everything fits.
  const room = Number.isFinite(rows) ? dialogTextRows(rows) - header.length - 1 : diff.length;
  const fits = diff.length <= room;
  // With little room, the hint takes the blank row's place, so the area keeps one row and the buttons stay on screen.
  const gap = fits || room >= 2;
  return {
    title: "Your profile has changed",
    lines: [...header, ...(fits ? [] : [SCROLL_HINT]), ...(gap ? [""] : [])],
    scroll: { lines: diff, rows: fits ? diff.length : Math.max(1, gap ? room - 1 : room) },
    buttons: ["Use the new profile", "Not now"],
  };
}

/** Whether the service holds a profile other than the accepted one. An empty profile and none accepted agree. */
export const profileWaits = (accepted: string | null, current: ProfileResponse | null): boolean => current !== null && current.body !== (accepted ?? "");

/**
 * `/profile` (section 9.7): the accepted profile, the one the agent receives, with the change that made it. When the
 * service holds a newer profile, the screen says so and offers `a`. `current` is null when the service cannot be reached.
 */
export function profileScreen(o: { accepted: AcceptedProfile | null; current: ProfileResponse | null; tz: string | null }): string[] {
  const { current } = o;
  const accepted = o.accepted?.body ?? null;
  const waiting = profileWaits(accepted, current);
  // The change of the text shown, never that of the newer profile waiting.
  const change = o.accepted === null ? null : changeLine(o.accepted, o.tz);
  const lines = [
    "Your profile",
    "",
    "This is the profile your agent receives.",
    ...(change === null ? [] : [change]),
    ...(current === null ? ["The lab service cannot be reached. This is the last profile you accepted."] : []),
    ...(waiting ? ["A newer profile is waiting for you to accept it."] : []),
    "",
    ...(accepted ? accepted.split("\n") : ["Your agent receives no profile."]),
    "",
    [...(waiting ? ["a: review and accept"] : []), ...(current === null ? [] : ["e: edit"]), "r: refresh", "Escape: back"].join(" · "),
  ];
  return wrapAll(lines, screenTextWidth());
}

/** PA-97: the full-screen editor of `/profile`. */
export const PROFILE_EDITOR = {
  title: "Edit your profile",
  keys: "Ctrl+S: save · Escape: stop editing",
  saved: "Your profile is saved. Your agent receives it from now on.",
  typedSince: "What you typed after Ctrl+S is not saved yet. Press Ctrl+S again to save it.",
} as const;

/** Escape in the editor with unsaved changes. "Keep editing" is selected first, so a stray Enter loses nothing. */
export const DISCARD_TEXT: CardText = { title: "Discard your changes?", lines: ["Your changes are not saved."], buttons: ["Discard", "Keep editing"] };
