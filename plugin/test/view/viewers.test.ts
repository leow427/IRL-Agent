import type { AdminViewer, AdminViewersResponse } from "@irl/shared";
import { expect, test } from "bun:test";
import { DIALOG_TEXT_WIDTH, SCREEN_TEXT_WIDTH } from "../../src/view/profile";
import { ROW_TEXT_WIDTH } from "../../src/view/table";
import { linkShown, newLinkConfirm, removeViewerConfirm, viewersView } from "../../src/view/viewers";
import { widthOf } from "../../src/view/width";
import { TZ } from "../support/status-fixtures";

const viewer = (id: number, name: string, over: Partial<AdminViewer> = {}): AdminViewer => ({
  id,
  name,
  created_at: "2026-12-01T15:00:00Z",
  last_visit_at: null,
  browsers: 0,
  link_expires_at: null,
  ...over,
});
const view = (viewers: AdminViewer[], over: Partial<AdminViewersResponse> = {}, tz: string | null = TZ) => viewersView({ viewers, notice_is_default: true, ...over }, { tz });

test("viewers show the last visit, the browsers and the unused link in words, in lab time", () => {
  const before = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const list = [
      viewer(1, "Person A", { last_visit_at: "2026-12-14T05:30:00Z", browsers: 2 }),
      viewer(2, "Person B", { link_expires_at: "2026-12-21T05:30:00Z" }),
    ];
    const v = view(list);
    expect(v.header).toEqual([
      "The managers' web dashboard shows who uses the machine, when and for which",
      "project.",
      "Days are in the lab's zone, America/Chicago.",
      "Browsers: how many are signed in now.",
      "",
      "  Viewer                       Last visit  Browsers  Unused link",
    ]);
    expect(v.rows).toEqual([
      { key: 1, lines: ["Person A                     2026-12-13         2  none"] },
      { key: 2, lines: ["Person B                     never              0  works until 2026-12-20"] },
    ]);
    expect(v.detail(1)).toEqual(["Person A was added on 2026-12-01."]);
    expect(v.detail(9)).toEqual([]);
    expect(view(list, {}, null).header).toContain("Days are in UTC.");
    expect(view(list, {}, null).rows[1]!.lines[0]).toEndWith("works until 2026-12-21");
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("with no viewer the screen says how to add one", () => {
  const v = view([]);
  expect(v.rows).toEqual([]);
  expect(v.header.at(-1)).toBe("No viewers yet. Press a to add one.");
  expect(v.header.join("\n")).not.toContain("Last visit");
});

test("a notice that is not the default warns before a link is sent", () => {
  const WARNING = "The staff notice is not the default text. Check that it says that the lab's managers can see these records, before you send a link. /notice shows it.";
  for (const list of [[], [viewer(1, "Person A")]]) {
    expect(view(list, { notice_is_default: false }).header.join(" ")).toContain(WARNING);
    expect(view(list).header.join(" ")).not.toContain("notice");
  }
});

test("two viewers with one name are told apart by their ids", () => {
  const v = view([viewer(1, "Person A"), viewer(12, "Person A")]);
  expect(v.rows.map((r) => r.lines[0]!.split("  ")[0])).toEqual(["Person A (viewer 1)", "Person A (viewer 12)"]);
});

test("the link is one whole string, however long the host is", () => {
  const expires = Date.parse("2026-12-21T05:30:00Z");
  for (const origin of ["http://127.0.0.1:8787", "https://workstation.robotics-laboratory.engineering.example.edu"]) {
    const link = `${origin}/dashboard/open/AbC-dEf_GhIjKlMnOpQrSt`;
    const shown = linkShown("Person A", link, expires, TZ);
    expect(shown.link).toBe(link);
    expect(shown.before.join(" ")).toBe("Link for Person A. It works once, until 2026-12-20 11:30 PM. Send it only to them.");
    expect(shown.after[0]).toBe("It is not shown again.");
    for (const line of [...shown.before, ...shown.after]) expect(line).not.toMatch(/http|dashboard|AbC|QrSt|example/);
  }
  expect(linkShown("Person A", "https://lab.example.edu/", expires, null).before.join(" ")).toContain("until 2026-12-21 5:30 AM UTC.");
});

test("a link to this computer's own address says that it opens nowhere else", () => {
  const after = (origin: string) => linkShown("Person A", `${origin}/dashboard/open/AbC`, 0, TZ).after.join(" ");
  for (const origin of ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"])
    expect(after(origin)).toBe("It is not shown again. This address works only on this computer. Someone on another computer cannot open it.");
  for (const origin of ["https://lab.example.edu", "https://localhost.example.edu"]) expect(after(origin)).toBe("It is not shown again.");
});

test("a new link asks only about what it changes", () => {
  expect(newLinkConfirm("Person A", { unusedLink: false, browsers: 0 })).toBeNull();
  expect(newLinkConfirm("Person A", { unusedLink: true, browsers: 0 })).toBe("Make a new link for Person A? The earlier unused link stops working.");
  const signedIn =
    "Browsers that are signed in stay signed in. If Person A says the last link did not work, someone else may have used it. Then remove them and add them again.";
  expect(newLinkConfirm("Person A", { unusedLink: false, browsers: 2 })).toBe(`Make a new link for Person A? ${signedIn}`);
  expect(newLinkConfirm("Person A", { unusedLink: true, browsers: 1 })).toBe(`Make a new link for Person A? The earlier unused link stops working. ${signedIn}`);
});

test("removing a viewer says that every browser is signed out", () => {
  expect(removeViewerConfirm("Person A")).toBe("Remove Person A? Every browser of theirs is signed out at once, and any unused link stops working.");
});

test("no viewers line is wider than 75 columns with an 80-character name", () => {
  for (const name of ["W".repeat(80), "界".repeat(80), `Person\n${"A".repeat(73)}`]) {
    const list = [1, 2].map((id) => viewer(id, name, { last_visit_at: "2026-12-14T05:30:00Z", browsers: 12, link_expires_at: "2026-12-21T05:30:00Z" }));
    const v = view(list, { notice_is_default: false });
    for (const line of [...v.header, ...v.detail(1)]) expect(widthOf(line)).toBeLessThanOrEqual(SCREEN_TEXT_WIDTH);
    for (const line of v.rows.flatMap((r) => r.lines)) expect(widthOf(line)).toBeLessThanOrEqual(ROW_TEXT_WIDTH);
    const shown = linkShown(name, "http://localhost:8787/", 0, null);
    for (const line of [...shown.before, ...shown.after]) expect(widthOf(line)).toBeLessThanOrEqual(DIALOG_TEXT_WIDTH);
    expect([...v.header, ...v.detail(1), ...v.rows.flatMap((r) => r.lines)].join("")).not.toContain("\n");
  }
});
