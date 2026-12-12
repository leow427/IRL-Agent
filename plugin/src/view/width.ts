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
