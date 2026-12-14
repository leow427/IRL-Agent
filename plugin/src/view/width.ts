/** The columns a terminal gives the text: a wide character, such as most CJK, takes two. */
export const widthOf = (text: string): number => Bun.stringWidth(text);

/** The text cut to `width` columns, ending in `…` when it was cut. */
export function fitLine(text: string, width: number): string {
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
 * shape. Every other character is kept, apart from the spaces at the breaks.
 */
export function wrapText(text: string, width: number): string[] {
  const expanded = expandTabs(text);
  const spaces = /^ */.exec(expanded)![0].length;
  const rest = expanded.slice(spaces);
  const indent = " ".repeat(Math.min(spaces, Math.floor(width / 2)));
  const room = width - indent.length;
  const lines: string[] = [];
  let line = "";
  for (const word of rest.split(" ")) {
    const joined = line === "" ? word : `${line} ${word}`;
    if (widthOf(joined) <= room) {
      line = joined;
      continue;
    }
    if (line !== "") lines.push(line);
    line = "";
    for (const ch of word) {
      if (widthOf(line + ch) > room) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
  }
  lines.push(line);
  return lines.map((l) => (l === "" ? l : indent + l));
}
