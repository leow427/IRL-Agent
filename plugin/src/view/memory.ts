import type { Budgets, Notes, Section } from "../core/memory/notes";
import type { CardText } from "./cards";
import { choiceTextWidth, screenTextWidth } from "./profile";
import { fitLine, widthOf, wrapText } from "./width";

/** What `/memory` shows: the signed-in account's notes and switch. `notes` is null when the file does not parse. */
export type MemoryShown = { user_id: number; enabled: boolean; notes: Notes | null; problem: string | null; budgets: Budgets };
/** A row of `/memory` the person can select: a note, or a project's heading. */
export type MemoryItem = { kind: "note"; section: Section; folder?: string; text: string } | { kind: "project"; folder: string };

/** The memory design's keys line is 87 columns, so it is split in two to fit 80 columns (Gaps, item 6). */
export const MEMORY_KEYS = {
  on: ["e edit   d delete a note   p clear a project", "f forget everything   o turn memory off   r refresh"],
  off: ["e edit   d delete a note   p clear a project", "f forget everything   o turn memory on   r refresh"],
} as const;
const TITLE = "Memory · private to this laptop · admins can't see it";
/** The column the design's counts end at. A longer heading pushes its count right, within the screen's width. */
const COUNT_END = 60;
const FOLDER_MAX = 40;

/** A folder path longer than 40 characters shows as `…` and its last 39 characters. */
export function folderLabel(folder: string): string {
  const chars = [...folder];
  return chars.length > FOLDER_MAX ? `…${chars.slice(-(FOLDER_MAX - 1)).join("")}` : folder;
}

const used = (notes: readonly string[]) => notes.reduce((sum, n) => sum + n.length, 0);
const count = (n: number, budget: number) => `${n.toLocaleString("en-US")} / ${budget.toLocaleString("en-US")}`;
/** A heading with its count set to end at the design's column, or at the edge of a narrower screen. */
function heading(label: string, counted: string): string {
  const gap = Math.max(1, Math.min(COUNT_END, screenTextWidth()) - widthOf(label) - widthOf(counted));
  return fitLine(`${label}${" ".repeat(gap)}${counted}`, screenTextWidth());
}

/** The folders in screen order: this folder first, then the others as the file lists them. */
function folders(notes: Notes, here: string): string[] {
  return Object.keys(notes.projects).toSorted((a, b) => Number(b === here) - Number(a === here));
}

/** The rows the person can select, in screen order. A file that does not parse has none. */
export function memoryItems(m: MemoryShown, here: string): MemoryItem[] {
  const n = m.notes;
  if (n === null) return [];
  return [
    ...n.coding.map((text) => ({ kind: "note" as const, section: "coding" as const, text })),
    ...n.conversation.map((text) => ({ kind: "note" as const, section: "conversation" as const, text })),
    ...folders(n, here).flatMap((folder) => [
      { kind: "project" as const, folder },
      ...n.projects[folder]!.map((text) => ({ kind: "note" as const, section: "project" as const, folder, text })),
    ]),
  ];
}

/**
 * `/memory` (memory design 5.4) at 80 columns, with the item `selected` marked by `>`. `here` is the TUI's folder.
 * Every project's notes are listed, so the person can see and delete each one. `selectedRow` is the line the
 * selection starts on, for scrolling it into view.
 */
export function memoryScreen(m: MemoryShown, here: string, selected: number): { lines: string[]; selectedRow: number | null } {
  const lines = [TITLE, ""];
  if (!m.enabled) lines.push("Memory is off. Your agent does not save notes or receive them.", "");
  let selectedRow: number | null = null;
  let item = 0;
  /** Adds the next item's rows, its first marked when selected. */
  const add = (rows: string[], indent: number) => {
    if (item++ === selected) {
      selectedRow = lines.length;
      rows[0] = `${" ".repeat(indent - 2)}> ${rows[0]!.slice(indent)}`;
    }
    lines.push(...rows);
  };
  const note = (text: string) => add(wrapText(`    ${text}`, screenTextWidth()), 4);
  const n = m.notes;
  if (n === null) {
    lines.push(...wrapText(m.problem ?? "", screenTextWidth()), ...wrapText("Your agent receives no notes until the file is fixed in an editor, or forgotten with f.", screenTextWidth()));
    lines.push("", m.enabled ? MEMORY_KEYS.on[1] : MEMORY_KEYS.off[1]);
    return { lines, selectedRow };
  }
  lines.push(heading("Style", count(used(n.coding) + used(n.conversation), m.budgets.style)));
  if (n.coding.length + n.conversation.length === 0) lines.push("  No notes yet.");
  for (const [title, notes] of [["Coding style", n.coding], ["Conversation style", n.conversation]] as const) {
    if (notes.length === 0) continue;
    lines.push(`  ${title}`);
    for (const text of notes) note(text);
  }
  lines.push("Projects");
  const list = folders(n, here);
  if (list.length === 0) lines.push("  No notes yet.");
  for (const folder of list) {
    const notes = n.projects[folder]!;
    add([heading(`  ${folderLabel(folder)}${folder === here ? " (this folder)" : ""}`, count(used(notes), m.budgets.project))], 2);
    for (const text of notes) note(text);
  }
  lines.push("", ...(m.enabled ? MEMORY_KEYS.on : MEMORY_KEYS.off));
  return { lines, selectedRow };
}

/** The questions `/memory` asks before it deletes. The harmless button is selected first (PA-108). */
export const MEMORY_DIALOGS = {
  edit: { title: "Edit the note", description: "One line of at most 200 characters." },
  remove: (text: string): CardText => ({ title: "Delete this note?", lines: wrapText(text, choiceTextWidth()), buttons: ["Delete", "Keep"] }),
  clear: (folder: string): CardText => ({
    title: "Clear this project's notes?",
    lines: wrapText(`Every note for ${folderLabel(folder)} is deleted.`, choiceTextWidth()),
    buttons: ["Clear", "Keep"],
  }),
  forget: (): CardText => ({
    title: "Forget everything?",
    lines: wrapText("Every note IRL Agent keeps about you on this laptop is deleted.", choiceTextWidth()),
    buttons: ["Forget everything", "Keep"],
  }),
} as const;
