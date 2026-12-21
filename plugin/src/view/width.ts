/** The terminal's columns: the TUI part follows them with `followColumns`. Until then, and in the view tests, 80. */
let columns = (): number => 80;
export const followColumns = (get: () => number = () => 80): void => void (columns = get);
/**
 * The columns of text in a box that leaves `margin` of the terminal's columns, at most `max`, the width made for 80
 * columns (F-1). Below 20 a terminal is too narrow to read anyway.
 */
export const textWidth = (max: number, margin: number): number => Math.max(20, Math.min(max, columns() - margin));

/** The columns a terminal gives the text: a wide character, such as most CJK, takes two. */
export const widthOf = (text: string): number => Bun.stringWidth(text);

/**
 * The text on one line, cut to `width` columns and ending in `…` when it was cut. A control character, such as a newline
 * in a device's name, measures no columns and would move what follows, so it becomes a space.
 */
export function fitLine(line: string, width: number): string {
  const text = line.replace(/\p{Cc}/gu, " ");
  if (widthOf(text) <= width) return text;
  let out = "";
  for (const ch of text) {
    if (widthOf(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** A display name cut to `max` columns (PA-76). */
export const cutName = (name: string, max = 20): string => fitLine(name, max);

/** Tabs as spaces to the next stop of 4 columns, as a terminal draws them, so the width can be measured. */
export function expandTabs(text: string): string {
  let out = "";
  for (const ch of text) out += ch === "\t" ? " ".repeat(4 - (widthOf(out) % 4)) : ch;
  return out;
}

/**
 * The line in lines of at most `width` columns, broken at spaces where it can and inside a word longer than a line.
 * Tabs become spaces. The line's indentation starts each of its lines, up to half the width, so a nested list keeps its
 * shape. `indent` adds columns to the lines after the first, within the same limit. Every other character is kept,
 * apart from the spaces at the breaks.
 */
export function wrapText(text: string, width: number, indent = 0): string[] {
  // A width below 1 is treated as 1: one character on each line, without indentation.
  width = Math.max(1, width);
  const expanded = expandTabs(text);
  const spaces = /^ */.exec(expanded)![0].length;
  const rest = expanded.slice(spaces);
  const first = Math.min(spaces, Math.floor(width / 2));
  const next = Math.min(spaces + indent, Math.floor(width / 2));
  const lines: string[] = [];
  const room = () => width - (lines.length === 0 ? first : next);
  let line = "";
  // A time keeps its AM or PM on its line (O-4).
  for (const word of rest.split(/(?<!\d) | (?![AP]M\b)/)) {
    const joined = line === "" ? word : `${line} ${word}`;
    if (widthOf(joined) <= room()) {
      line = joined;
      continue;
    }
    if (line !== "") lines.push(line);
    line = "";
    for (const ch of word) {
      if (widthOf(line + ch) > room()) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
  }
  lines.push(line);
  return lines.map((l, i) => (l === "" ? l : " ".repeat(i === 0 ? first : next) + l));
}
