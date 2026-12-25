import type { NoticeResponse } from "@irl/shared";
import type { ToastEvent } from "../core/notify";
import type { CardText } from "./cards";
import { choiceTextWidth, dialogTextRows, screenTextWidth } from "./profile";
import { cutName, wrapText } from "./width";

/** D-51 and section 5.6 of the client plugin design: the sign-in dialog's two lines, each over its input. */
export const SIGN_IN = { studentId: "Enter student ID for IRL Agent", code: "One-time code, if your account needs one (Enter to skip)" } as const;
/** Enter in a sign-in dialog opened again while an earlier try is on its way. */
export const SIGN_IN_UNDER_WAY = "Your first try has not been answered yet. Try again in a moment.";

/** PA-78: "Hello, " right after the account's first enrollment ever, "Hello again, " otherwise. The name is cut to 40. */
export const greetingText = (firstDevice: boolean, name: string): string => `${firstDevice ? "Hello, " : "Hello again, "}${cutName(name, 40)}`;

/** D-52: the line typed out one character at a time, the whole line at `totalMs`. */
export function typingFrames(text: string, totalMs = 1000): Array<{ atMs: number; text: string }> {
  const chars = [...text];
  return chars.map((_, i) => ({ atMs: Math.round(((i + 1) * totalMs) / chars.length), text: chars.slice(0, i + 1).join("") }));
}

/** PA-79: shown once per client start when the service recommends a newer version. */
export const updateToast = (version: string): ToastEvent => ({ message: `IRL Agent ${version} is available. Start irl again or run irl-update.`, variant: "info" });

/** PA-423: said wherever the client cannot read or show what the service sent. */
export const MISMATCH = "The versions of this client and the lab service do not match. Start irl again, or run irl-update.";

/** The dialog for `client_too_old`. */
export const UPDATE_DIALOG = { title: "IRL Agent needs an update", message: "Update: restart irl or run irl-update. The lab's model is paused until then." } as const;

/** The notice's title after an account's first sign-in ever. */
export const NOTICE_TITLE = "Welcome to IRL Agent";
/** Its title otherwise: on another laptop, or when the text changed (PA-238). */
export const RECORDS_TITLE = "What IRL Agent records";

const paragraphs = (n: NoticeResponse, width: number) => [n.notice, "", n.usage_rules].flatMap((t) => t.split("\n")).flatMap((l) => wrapText(l, width));

/** Said when the notice does not fit its dialog. */
export const NOTICE_SCROLL = "Up and Down scroll the text.";

/**
 * D-16: the notice and the usage rules in one dialog with one button. On a terminal of `rows` rows, a text that does not
 * fit scrolls, so OK stays on screen.
 */
export function noticeText(n: NoticeResponse, title = NOTICE_TITLE, rows = Number.POSITIVE_INFINITY): CardText {
  const lines = paragraphs(n, choiceTextWidth());
  // No height given, everything fits.
  const room = Number.isFinite(rows) ? dialogTextRows(rows) : lines.length;
  if (lines.length <= room) return { title, lines, buttons: ["OK"] };
  const head = room > 2 ? [NOTICE_SCROLL, ""] : [NOTICE_SCROLL];
  return { title, lines: head, scroll: { lines, rows: Math.max(1, room - head.length) }, buttons: ["OK"] };
}

/** `/notice` (section 11.4): the notice and the usage rules again, and where the memory notes are kept. */
export const noticeScreen = (n: NoticeResponse): string[] => [
  "The notice and the usage rules",
  "",
  ...paragraphs(n, screenTextWidth()),
  "",
  "Memory notes stay on this laptop. See /memory.",
  "",
  "r: refresh · Escape: back",
];
