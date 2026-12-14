import type { ProfileResponse } from "@irl/shared";
import type { CardText } from "./cards";
import { formatDay, formatLocalTime } from "./time";
import { cutName, wrapText } from "./width";

/** The columns of text in a large dialog at 80 columns, as the device notice measures it. */
export const DIALOG_TEXT_WIDTH = 74;
/**
 * The columns of text on a screen at 80 columns: inside its padding of two on each side, less the column of the
 * scrollbox's vertical bar. OpenTUI 0.9.13 shows that bar as soon as the text overflows, one column wide and not
 * drawn over the text, and it is kept as the only sign that a long profile scrolls.
 */
export const SCREEN_TEXT_WIDTH = 75;
const MAX_DIFF_LINES = 40;
/** shortcut: two very long, wholly different profiles are shown as all removed then all added, past this many cells. */
const MAX_DIFF_CELLS = 4_000_000;
/** How the service names the device of an own edit once that device is removed. */
const REMOVED_DEVICE = "a removed device";

/** The project picker (section 11.4, PA-84). */
export const PROJECT_PICKER = { title: "Which IRL project is this folder for?", none: "Not an IRL project" } as const;
/** A save refused with `profile_changed`: another device or an admin changed the profile since it was shown. */
export const PROFILE_CHANGED = "Your profile changed elsewhere. Reload it before editing.";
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

/** The pinned last line of a diff cut short: how many of its lines are not shown. */
const moreLines = (n: number) => `… ${n} more lines`;

/** The lines that differ, `- ` for a removed line and `+ ` for an added one, at most 40, then a count of the rest. */
export function profileDiff(oldBody: string, newBody: string): string[] {
  const out = diffLines(oldBody, newBody);
  return out.length > MAX_DIFF_LINES ? [...out.slice(0, MAX_DIFF_LINES), moreLines(out.length - MAX_DIFF_LINES)] : out;
}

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

/** Who made the profile's last change and when, in lab time, or null when the account has no profile. */
export function changeLine(p: ProfileChange, tz: string): string | null {
  if (p.updated_at === null) return null;
  const ms = Date.parse(p.updated_at);
  const when = `${formatDay(ms, tz)} at ${formatLocalTime(ms, tz)}`;
  if (p.updated_by === "admin") return `Changed by an admin on ${when}.`;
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
  wrapText(line.slice(2), DIALOG_TEXT_WIDTH - 2).map((row, i) => (i === 0 ? line.slice(0, 2) : "  ") + row);

/**
 * Section 9.7 and PA-82: the dialog that asks the person to accept a changed profile, with the change as a diff. On a
 * terminal of `rows` rows, the diff shows only the whole lines that fit with the buttons still on screen, at most 40,
 * then a count of the lines not shown.
 */
export function acceptanceText(accepted: string | null, p: ProfileResponse, tz: string, rows = Number.POSITIVE_INFINITY): CardText {
  const change = changeLine(p, tz);
  const header = wrapAll(
    [
      ...(change === null ? [] : [change]),
      ...(isOwnEdit(p) ? ["Your agent gets it only after you accept it.", "If you did not make this change, remove that device with /devices."] : []),
      "",
    ],
    DIALOG_TEXT_WIDTH,
  );
  const blocks = diffLines(accepted ?? "", p.body).map(wrapDiffLine);
  const room = dialogTextRows(rows) - header.length;
  let diff = blocks.flat();
  if (blocks.length > MAX_DIFF_LINES || diff.length > room) {
    // One row is kept for the count of the lines not shown.
    diff = [];
    let shown = 0;
    for (const b of blocks) {
      if (shown === MAX_DIFF_LINES || diff.length + b.length > room - 1) break;
      diff.push(...b);
      shown++;
    }
    diff.push(moreLines(blocks.length - shown));
  }
  return { title: "Your profile has changed", lines: [...header, ...diff], buttons: ["Use the new profile", "Not now"] };
}

/** Whether the service holds a profile other than the accepted one. An empty profile and none accepted agree. */
export const profileWaits = (accepted: string | null, current: ProfileResponse | null): boolean => current !== null && current.body !== (accepted ?? "");

/**
 * `/profile` (section 9.7): the accepted profile, the one the agent receives, with the change that made it. When the
 * service holds a newer profile, the screen says so and offers `a`. `current` is null when the service cannot be reached.
 */
export function profileScreen(o: { accepted: AcceptedProfile | null; current: ProfileResponse | null; tz: string }): string[] {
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
    [...(waiting ? ["a: review and accept"] : []), ...(current === null ? [] : ["e: edit"]), "Escape: back"].join(" · "),
  ];
  return wrapAll(lines, SCREEN_TEXT_WIDTH);
}

/** PA-97: the full-screen editor of `/profile`. */
export const PROFILE_EDITOR = {
  title: "Edit your profile",
  keys: "Ctrl+S: save · Escape: stop editing",
  saved: "Your profile is saved. Your agent receives it from now on.",
} as const;

/** Escape in the editor with unsaved changes. "Keep editing" is selected first, so a stray Enter loses nothing. */
export const DISCARD_TEXT: CardText = { title: "Discard your changes?", lines: ["Your changes to the profile are not saved."], buttons: ["Discard", "Keep editing"] };
