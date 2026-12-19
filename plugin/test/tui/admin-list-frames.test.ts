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
  const row15 = ["> Row 15.", "more 15."];
  expect(JSON.parse(out)).toEqual({
    opened: ["> Row 1.", "more 1."],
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
    bottom: ["> Row 111.", "more 111.", "", "Up and Down: select · ]: next page · r: refresh · Escape: back"],
    longer: ["> Row 111.", "more 111.", "last."],
    headed: ["Heading", "> Row 111.", "more 111."],
    // At every height, Page Down shows the row it selects and Page Up the first one again, with its heading from the
    // height where both just fill the area.
    heights: [7, 8, 9, 10, 11, 12, 13, 14].map((height) => [height, "> Row 111.", height < 9 ? "Header" : "Heading", "> Row 101."]),
    // Back on the first row, its heading is on screen too.
    heading: ["Heading", "> Row 101.", "more 101."],
  });
}, 30_000);
