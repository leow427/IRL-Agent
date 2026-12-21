import { expect, test } from "bun:test";
import { choiceTextWidth } from "../../src/view/booking";
import { dialogTextWidth, screenTextWidth } from "../../src/view/profile";
import { type Column, keyLines, rowTextWidth, table } from "../../src/view/table";
import { followColumns, widthOf, wrapText } from "../../src/view/width";

const COLS: Column[] = [
  { title: "Name", width: "rest" },
  { title: "Role", width: 6 },
  { title: "Turns", width: 5, align: "right" },
];

test("a table never exceeds its width and cuts cells with an ellipsis", () => {
  const wide = ["名".repeat(60), "administrator", "1234567"];
  for (const width of [screenTextWidth(), rowTextWidth(), 30]) {
    const lines = table(COLS, [["W".repeat(80), "admin", "12"], wide], width);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(width);
    expect(lines[1]).toContain("W…  admin");
    expect(lines[2]).toEndWith("admin…  1234…");
  }
  // Without a width, a table fills the screen's text.
  expect(widthOf(table(COLS, [["W".repeat(80), "admin", "12345"]])[1]!)).toBe(75);
});

test("right-aligned columns line up", () => {
  expect(table(COLS, [["Person A", "staff", "7"], ["Person B", "admin", "1,204"]], 30)).toEqual([
    "Name             Role    Turns",
    "Person A         staff       7",
    "Person B         admin   1,204",
  ]);
  // No line ends in spaces.
  expect(table([{ title: "Name", width: 10 }, { title: "Note", width: 8 }], [["Person A", ""]], 20)).toEqual(["Name        Note", "Person A"]);
});

test("wrapText with an indent indents the following lines, and without one is unchanged", () => {
  expect(wrapText("one two three four", 9, 3)).toEqual(["one two", "   three", "   four"]);
  expect(wrapText("one two three four", 9)).toEqual(["one two", "three", "four"]);
  // The indent adds to the line's own, and a word longer than a line is broken at the narrower width.
  expect(wrapText(`  one ${"x".repeat(12)}`, 10, 2)).toEqual(["  one", "    xxxxxx", "    xxxxxx"]);
  // An indent wider than half the line still leaves room for the text.
  for (const line of wrapText("one two three four", 8, 40)) expect(widthOf(line)).toBeLessThanOrEqual(8);
});

test("the key line breaks between keys, never inside one", () => {
  const items = ["Up and Down: select", "Enter: actions", "a: add a person", "o: change the role", "r: refresh", "Escape: back"];
  expect(keyLines(items)).toEqual(["Up and Down: select · Enter: actions · a: add a person · o: change the role", "r: refresh · Escape: back"]);
  expect(keyLines(["r: refresh", "Escape: back"])).toEqual(["r: refresh · Escape: back"]);
});

test("F-1: in a terminal narrower than 80 columns, the text widths follow it, and a table still draws", () => {
  try {
    followColumns(() => 50);
    // A dialog keeps a column from each edge and pads two on each side. A screen pads two on each side and keeps a column for the scroll bar.
    expect([screenTextWidth(), dialogTextWidth(), choiceTextWidth(), rowTextWidth()]).toEqual([45, 44, 44, 43]);
    const lines = table(COLS, [["Person A", "staff", "7"]], 10);
    expect(lines[1]).toStartWith("Person A");
  } finally {
    followColumns();
  }
  // At 80 columns and wider, the widths made for 80 columns.
  expect([screenTextWidth(), dialogTextWidth(), choiceTextWidth(), rowTextWidth()]).toEqual([75, 74, 56, 73]);
  followColumns(() => 200);
  expect(screenTextWidth()).toBe(75);
  followColumns();
});

test("O-4: a time is never broken from its AM or PM", () => {
  expect(wrapText("Cancel the booking on Mon 14, 11:00 AM to 12:00 PM?", 36)).toEqual(["Cancel the booking on Mon 14,", "11:00 AM to 12:00 PM?"]);
  // Elsewhere, AM breaks as any word.
  expect(wrapText("I AM ok", 3)).toEqual(["I", "AM", "ok"]);
});

test("wrapText treats a width below 1 as 1: every character is kept, one to a line, and the indentation is dropped", () => {
  for (const width of [1, 0, -5]) expect(wrapText("  ab cd", width)).toEqual(["a", "b", "c", "d"]);
  expect(wrapText("ab", 1, 3)).toEqual(["a", "b"]);
});
