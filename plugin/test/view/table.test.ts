import { expect, test } from "bun:test";
import { SCREEN_TEXT_WIDTH } from "../../src/view/profile";
import { type Column, keyLines, ROW_TEXT_WIDTH, table } from "../../src/view/table";
import { widthOf, wrapText } from "../../src/view/width";

const COLS: Column[] = [
  { title: "Name", width: "rest" },
  { title: "Role", width: 6 },
  { title: "Turns", width: 5, align: "right" },
];

test("a table never exceeds its width and cuts cells with an ellipsis", () => {
  const wide = ["名".repeat(60), "administrator", "1234567"];
  for (const width of [SCREEN_TEXT_WIDTH, ROW_TEXT_WIDTH, 30]) {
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
