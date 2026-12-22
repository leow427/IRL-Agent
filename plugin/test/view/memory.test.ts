import { expect, test } from "bun:test";
import type { Notes } from "../../src/core/memory/notes";
import { MEMORY_KEYS, memoryItems, memoryScreen, type MemoryShown } from "../../src/view/memory";
import { widthOf } from "../../src/view/width";

const HERE = "/work/booking-screens";

const shown = (notes: Notes | null, over: Partial<MemoryShown> = {}): MemoryShown => ({
  user_id: 7,
  enabled: true,
  notes,
  problem: null,
  budgets: { style: 2000, project: 2000 },
  ...over,
});

const DESIGN: Notes = {
  coding: ["TypeScript with strict mode. Prefers small functions.", "Writes tests with Bun's test runner."],
  conversation: ["Prefers short answers without a summary at the end."],
  projects: { "/work/old-kiosk": ["k".repeat(200), "Kiosk runs on a Raspberry Pi."], [HERE]: ["Left off at the cancel button."] },
};

test("the memory screen matches the memory design's layout at 80 columns", () => {
  const { lines } = memoryScreen(shown(DESIGN), HERE, -1);
  expect(lines.slice(0, 8)).toEqual([
    "Memory · private to this laptop · admins can't see it",
    "",
    "Style                                            140 / 2,000",
    "  Coding style",
    "    TypeScript with strict mode. Prefers small functions.",
    "    Writes tests with Bun's test runner.",
    "  Conversation style",
    "    Prefers short answers without a summary at the end.",
  ]);
  // This folder's project comes first, and every project's notes are listed.
  expect(lines.slice(8, 11)).toEqual(["Projects", "  /work/booking-screens (this folder)             30 / 2,000", "    Left off at the cancel button."]);
  expect(lines[11]).toBe("  /work/old-kiosk                                229 / 2,000");
  expect(lines).toContain("    Kiosk runs on a Raspberry Pi.");
  // Each count ends at the design's column 60.
  for (const row of [lines[2]!, lines[9]!, lines[11]!]) expect(widthOf(row)).toBe(60);
  // The design's keys line is 87 columns, so it is split in two (Gaps, item 6).
  expect(lines.slice(-2)).toEqual(["e edit   d delete a note   p clear a project", "f forget everything   o turn memory off   r refresh"]);
  expect(MEMORY_KEYS.on).toEqual(["e edit   d delete a note   p clear a project", "f forget everything   o turn memory off   r refresh"]);
});

test("the selection is marked with a sign, and the items follow the screen's order", () => {
  const items = memoryItems(shown(DESIGN), HERE);
  expect(items.map((i) => (i.kind === "note" ? i.text.slice(0, 10) : `[${i.folder}]`))).toEqual([
    "TypeScript",
    "Writes tes",
    "Prefers sh",
    `[${HERE}]`,
    "Left off a",
    "[/work/old-kiosk]",
    "k".repeat(10),
    "Kiosk runs",
  ]);
  expect(items[4]).toEqual({ kind: "note", section: "project", folder: HERE, text: "Left off at the cancel button." });
  const note = memoryScreen(shown(DESIGN), HERE, 1);
  expect(note.lines[note.selectedRow!]).toBe("  > Writes tests with Bun's test runner.");
  const project = memoryScreen(shown(DESIGN), HERE, 5);
  expect(project.lines[project.selectedRow!]).toBe("> /work/old-kiosk                                229 / 2,000");
  expect(memoryScreen(shown(DESIGN), HERE, -1).selectedRow).toBeNull();
});

test("memory off, no notes, and a file that does not parse each say so in words", () => {
  const off = memoryScreen(shown(DESIGN, { enabled: false }), HERE, -1).lines;
  expect(off).toContain("Memory is off. Your agent does not save notes or receive them.");
  expect(off.at(-1)).toBe("f forget everything   o turn memory on   r refresh");
  const none = memoryScreen(shown({ coding: [], conversation: [], projects: {} }), HERE, -1).lines;
  expect(none).toEqual([
    "Memory · private to this laptop · admins can't see it",
    "",
    "Style                                              0 / 2,000",
    "  No notes yet.",
    "Projects",
    "  No notes yet.",
    "",
    ...MEMORY_KEYS.on,
  ]);
  const broken = memoryScreen(shown(null, { problem: "Line 3 of the notes file is not a heading or a note." }), HERE, -1).lines;
  expect(broken).toContain("Line 3 of the notes file is not a heading or a note.");
  expect(broken.join(" ")).toContain("Your agent receives no notes until the file is fixed in an editor, or forgotten with f.");
  expect(memoryItems(shown(null, { problem: "x" }), HERE)).toEqual([]);
});

test("no memory line is wider than 80 columns with a 200-character folder path and 200-character notes", () => {
  const long = `/${"f".repeat(199)}`;
  const notes: Notes = {
    coding: ["c".repeat(200), "word ".repeat(40).trim()],
    conversation: ["漢".repeat(200)],
    projects: { [long]: ["p".repeat(200)], [`${long}x`]: ["q".repeat(200)] },
  };
  for (const folder of [long, HERE]) {
    for (let selected = -1; selected < 8; selected++) {
      const { lines } = memoryScreen(shown(notes, { budgets: { style: 100_000, project: 100_000 } }), folder, selected);
      // The screen's text has 75 of the 80 columns, inside its padding and the scroll bar.
      for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(75);
    }
  }
  const { lines } = memoryScreen(shown(notes), long, -1);
  expect(lines).toContain(`  …${long.slice(-39)} (this folder) 200 / 2,000`);
});
