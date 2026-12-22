import { expect, test } from "bun:test";
import { join, resolve } from "node:path";

test("an admin list keeps its selected row on screen, whole, whatever changes but the mouse wheel", async () => {
  const run = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", join("test", "support", "admin-list-frames.tsx")], {
    cwd: resolve(import.meta.dir, "../.."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  expect({ code: await run.exited, err }).toEqual({ code: 0, err: "" });
  const unread = "1 alert is unread. Open System (9) to read it.";
  const row15 = ["> Row 15.", "more 15."];
  expect(JSON.parse(out)).toEqual({
    opened: ["> Row 1.", "more 1."],
    // The banner takes the blank line at the top, so nothing below it moves.
    banner: { first: "", over: unread, moved: false, drawn: true },
    projects: { first: "", over: unread, moved: false, drawn: true },
    moved: row15,
    filtered: row15,
    everyone: row15,
    failed: row15,
    returned: row15,
    resized: row15,
    // Scrolled away by the wheel, and left there by a change that moves no row.
    wheel: null,
    ticked: null,
    up: ["> Row 14.", "more 14."],
    // After the wheel, a filter and another page each make another row the first one, which is shown.
    away: null,
    refiltered: ["> Row 2.", "more 2."],
    paged: ["> Row 102.", "more 102."],
    // The last row on screen gets one more line, and then a heading above it.
    bottom: ["> Row 111.", "more 111.", "Up and Down: select · ]: next page · r: refresh · Escape: back", ""],
    longer: ["> Row 111.", "more 111.", "last."],
    headed: ["Heading", "> Row 111.", "more 111."],
    // At every height, Page Down shows the row it selects and Page Up the first one again, with its heading from the
    // height where both just fill the area.
    heights: [7, 8, 9, 10, 11, 12, 13, 14].map((height) => [height, "> Row 111.", "Heading", "> Row 101."]),
    // Back on the first row, its heading is on screen too.
    heading: ["Heading", "> Row 101.", "more 101."],
    // The text area in place of a list: its draft outlives the route, and a save brings the list back.
    read: ["Profile", "Body", "Up and Down: scroll · e: edit · r: refresh · Escape: back"],
    typed: ["Edit it", "A note.", "Ctrl+S: save · Escape: stop editing", "New Body"],
    left: [],
    back: ["Edit it", "A note.", "Ctrl+S: save · Escape: stop editing", "New Body"],
    saved: [["New Body"], ["Profile", "Body", "Up and Down: scroll · e: edit · r: refresh · Escape: back"]],
    long: ["Edit it", "A note.", "Ctrl+S: save · Escape: stop editing", "Line 1"],
    longEnd: ["Edit it", "A note.", "Ctrl+S: save · Escape: stop editing", "Line 69", "EndLine 70"],
    figures: ["Figures", "30 days, line 9, read 1", "30 days, line 9, read 2", "30 days, line 9, read 3", "Figures"],
    // O-1: the text fills columns 3 to 77 and the scroll bar is drawn in column 79, with a blank column between them.
    wide: { text: 77, bar: 78 },
    // F-1: 75 columns of text at 80, and 45 once the terminal is 50 wide.
    rewrapped: [75, 45],
    heightsOfText: ["80x24", "60x15", "60x8"].map((size) => ({ size, missed: [], kept: true })),
    lowLists: ["80x24", "80x16", "60x15", "60x12", "60x20", "70x12"].map((size) => ({ size, missed: [] })),
    edges: { below: true, above: true, resized: true },
    calendar: { days: 24, legend: true },
    // Wrapped by the renderer, the link copies with no line break and no space.
    link: { rows: 3, whole: true },
  });
}, 30_000);
