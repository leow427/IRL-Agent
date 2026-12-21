import { screenTextWidth } from "./profile";
import { fitLine, widthOf } from "./width";

/** The columns of text in a list row: the list screen puts a two-column marker before each of its lines. */
export const rowTextWidth = (): number => screenTextWidth() - 2;

/**
 * One row of an admin list, of one or more lines of at most `rowTextWidth()` columns. The selection skips a row whose
 * `key` is null, a heading.
 */
export type AdminListRow<K> = { lines: string[]; key: K | null };

/** A column of `table`. One column of a table takes the `rest` of its width. */
export type Column = { title: string; width: number | "rest"; align?: "left" | "right" };

/** A header line, then a line per row, two spaces between columns. A cell wider than its column is cut with `…`. */
export function table(cols: Column[], rows: string[][], width = screenTextWidth()): string[] {
  const fixed = cols.reduce((sum, c) => sum + (c.width === "rest" ? 0 : c.width), 2 * (cols.length - 1));
  return [cols.map((c) => c.title), ...rows].map((cells) =>
    cols
      .map((c, i) => {
        // shortcut: below its fixed columns' width a table keeps 8 columns for the rest and grows past `width`, which the
        // terminal then wraps; drop or stack columns if lists in narrow terminals matter.
        const room = c.width === "rest" ? Math.max(8, width - fixed) : c.width;
        const text = fitLine(cells[i]!, room);
        const space = " ".repeat(Math.max(0, room - widthOf(text)));
        return c.align === "right" ? space + text : text + space;
      })
      .join("  ")
      .trimEnd(),
  );
}

/** A screen's keys, such as `r: refresh`, in as few lines as hold them, each key whole. */
export function keyLines(items: string[]): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const joined = lines.length === 0 ? item : `${lines.at(-1)} · ${item}`;
    if (lines.length > 0 && widthOf(joined) <= screenTextWidth()) lines[lines.length - 1] = joined;
    else lines.push(item);
  }
  return lines;
}
