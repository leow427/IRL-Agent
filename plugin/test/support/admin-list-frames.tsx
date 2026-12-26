/**
 * Draws an admin list with OpenTUI and Solid as OpenCode does, and prints one JSON object of the rows on screen in each
 * case. `admin-list-frames.test.ts` runs it in a process of its own, with `@opentui/solid/preload`, since the other TUI
 * tests replace the JSX runtime.
 */
import { testRender } from "@opentui/solid";
import { createSignal, Show } from "solid-js";
import { adminListScreen } from "../../src/tui/admin-list";
import { CardView } from "../../src/tui/card";
import { createCalendarScreen } from "../../src/tui/calendar";
import { createReadScreen } from "../../src/tui/read-screen";
import { createScreenText } from "../../src/tui/screen";
import { createTextEditor } from "../../src/tui/text-editor";
import { screenTextWidth } from "../../src/view/profile";
import { followColumns } from "../../src/view/width";

const [route, setRoute] = createSignal<{ type: string; name?: string }>({ type: "home" });
const [person, setPerson] = createSignal<string | null>(null);
const [banner, setBanner] = createSignal("");
const [tick, setTick] = createSignal(0);
/** The row with a heading above it, and the row with one more line. */
const [heading, setHeading] = createSignal(0);
const [longer, setLonger] = createSignal(0);
let layer!: { commands: Array<{ bind: string; run(): unknown }> };
let render!: (o: object) => any;
let fail = false;
const ctx = {
  ui: { router: { register: (r: { render: typeof render }) => ((render = r.render), () => {}), navigate: setRoute, current: route } },
  keymap: { layer: (f: () => typeof layer) => void (layer = f()), mode: { current: () => "base" } },
};
const page = (from: number) => Array.from({ length: 20 }, (_, i) => ({ id: from + i, person: i === 14 ? "B" : i === 0 ? "C" : "A" }));
type Row = ReturnType<typeof page>[number];
let rows = page(1);
const list = adminListScreen<Row[], { id: number }>(ctx as never, { account: () => 2, banner } as never, {
  name: "admin_test",
  title: "Test",
  load: async () => (fail ? { ok: false, message: "word ".repeat(60) } : { ok: true, value: rows }),
  view: (data) => {
    tick();
    // A fresh key object per call, as a view builds its rows.
    const shown = data.filter((r) => person() === null || r.person === person()).flatMap((r) => [
      ...(heading() === r.id ? [{ key: null, lines: ["Heading"] }] : []),
      { key: { id: r.id }, lines: [`Row ${r.id}.`, `  more ${r.id}.`, ...(longer() === r.id ? ["  last."] : [])] },
    ]);
    return { header: ["Header"], rows: shown };
  },
  actions: [{ id: "next", key: "]", label: "next page", run: (c) => ((rows = page(101)), void c.reload({ top: true })) }],
});
const t = await testRender(() => <Show when={route().name === "admin_test"}>{render({})}</Show>, { width: 80, height: 20 });
const press = (bind: string) => layer.commands.find((c) => c.bind === bind)!.run();
const wheel = async (direction: "up" | "down") => {
  for (let i = 0; i < 40; i++) await t.mockMouse.scroll(10, 5, direction);
};
/** Lets the read answer and the screen settle, then returns the marked line with those beside it, if on screen. */
const seen = async (above = 0, below = 1) => {
  await Bun.sleep(5);
  for (let i = 0; i < 3; i++) await t.renderOnce();
  const lines = t.captureCharFrame().split("\n").map((l) => l.replace(/[█▀▄]/g, "").trim());
  const i = lines.findIndex((l) => l.startsWith(">"));
  return i < 0 ? null : lines.slice(i - above, i + 1 + below);
};

const out: Record<string, unknown> = {};
list.open();
out.opened = await seen();
const unread = "1 alert is unread. Open System (9) to read it.";
/** Every line on screen without the banner and once it is there. */
const bannered = async (w: typeof t) => {
  const frame = async () => {
    for (let i = 0; i < 3; i++) await w.renderOnce();
    return w.captureCharFrame().split("\n");
  };
  const [first, ...rest] = await frame();
  setBanner(unread);
  const [over, ...below] = await frame();
  setBanner("");
  return { first: first!.trim(), over: over!.trim(), moved: !Bun.deepEquals(rest, below), drawn: rest.some((l) => l.includes(">")) };
};
out.banner = await bannered(t);
for (let i = 0; i < 14; i++) press("down");
out.moved = await seen();
setPerson("B");
out.filtered = await seen();
setPerson(null);
out.everyone = await seen();
fail = true;
press("r");
out.failed = await seen();
fail = false;
press("r");
await seen();
setRoute({ type: "home" });
await seen();
setRoute({ type: "plugin", name: "admin_test" });
out.returned = await seen();
t.resize(80, 12);
out.resized = await seen();
// The mouse wheel moves the rows away from the selection, and an unrelated change leaves them there.
await wheel("up");
out.wheel = await seen();
setTick(1);
out.ticked = await seen();
press("up");
out.up = await seen();
// Another row becomes the selected one, the first again, while the wheel has moved the rows away from it.
t.resize(80, 20);
press("pageup");
press("pageup");
await seen();
await wheel("down");
out.away = await seen();
setPerson("A");
out.refiltered = await seen();
await wheel("down");
press("]");
out.paged = await seen();
setPerson(null);
// The selected row, the last one on screen, gets one more line, and then a heading above it.
await seen();
press("pagedown");
out.bottom = await seen(0, 3);
setLonger(111);
out.longer = await seen(0, 2);
setLonger(0);
press("pageup");
await seen();
press("pagedown");
await seen();
setHeading(111);
out.headed = await seen(1);
press("pageup");
// Every height, also one where the row is as tall as its area, or taller.
setHeading(101);
out.heights = [];
for (let height = 7; height <= 14; height++) {
  t.resize(80, height);
  await seen();
  press("pagedown");
  const down = await seen();
  press("pageup");
  (out.heights as unknown[]).push([height, down?.[0], ...((await seen(1)) ?? []).slice(0, 2)]);
}
out.heading = await seen(1);
t.renderer.destroy();

// A list with a text area, which takes its place while it edits, is drawn again with the text typed, and gives way.
const editor = createTextEditor(ctx as never, { spec: () => null } as never, () => {});
const saved: string[] = [];
let body = "Body";
const profile = adminListScreen<string, number>(ctx as never, { account: () => 2, banner } as never, {
  name: "admin_edit",
  title: "Profile",
  load: async () => ({ ok: true, value: body }),
  view: () => ({ header: ["Body"], rows: [] }),
  editor,
  actions: [{ id: "edit", key: "e", label: "edit", run: () => editor.open({ title: "Edit it", note: "A note.", body, onSave: async (b) => (saved.push(b), null), onClose() {} }) }],
});
const p = await testRender(() => <Show when={route().name === "admin_edit"}>{render({})}</Show>, { width: 80, height: 12 });
const frame = async () => {
  await Bun.sleep(5);
  for (let i = 0; i < 3; i++) await p.renderOnce();
  return p.captureCharFrame().split("\n").map((l) => l.trim()).filter(Boolean);
};
profile.open();
out.read = await frame();
press("e");
await frame();
await p.mockInput.typeText("New ");
out.typed = await frame();
setRoute({ type: "home" });
out.left = await frame();
setRoute({ type: "plugin", name: "admin_edit" });
out.back = await frame();
press("ctrl+s");
out.saved = [[...saved], await frame()];
// A text longer than the screen leaves the lines above it in place, also after typing on its last line.
body = Array.from({ length: 70 }, (_, i) => `Line ${i + 1}`).join("\n");
press("e");
out.long = (await frame()).slice(0, 4);
for (let i = 0; i < 80; i++) p.mockInput.pressArrow("down");
await p.mockInput.typeText("End");
const ended = await frame();
out.longEnd = [...ended.slice(0, 3), ...ended.slice(-2)];
p.renderer.destroy();

// A view without rows scrolls whole: another window starts at its first line, and a refresh stays where it was.
let days = 30;
let reads = 0;
const figures = adminListScreen<number, number>(ctx as never, { account: () => 2, banner } as never, {
  name: "admin_figures",
  title: "Figures",
  load: async () => ({ ok: true, value: (reads++, days) }),
  // Every line changes at each read, as a chart's may.
  view: (n) => ({ header: Array.from({ length: 40 }, (_, i) => `${n} days, line ${i + 1}, read ${reads}`), rows: [] }),
  actions: [{ id: "window", key: "w", label: "next window", run: (c) => ((days = 90), void c.reload({ top: true })) }],
});
const f = await testRender(() => <Show when={route().name === "admin_figures"}>{render({})}</Show>, { width: 80, height: 12 });
const firstLine = async () => {
  await Bun.sleep(5);
  for (let i = 0; i < 3; i++) await f.renderOnce();
  return f.captureCharFrame().split("\n").map((l) => l.replace(/[█▀▄]/g, "").trim()).find(Boolean);
};
figures.open();
out.figures = [await firstLine()];
press("pagedown");
(out.figures as unknown[]).push(await firstLine());
press("r");
(out.figures as unknown[]).push(await firstLine());
// As a timer does.
figures.refresh();
(out.figures as unknown[]).push(await firstLine());
press("w");
(out.figures as unknown[]).push(await firstLine());
f.renderer.destroy();

// O-1: a line as wide as the screen's text, 75 columns, keeps a blank column before the scroll bar.
const wide = adminListScreen<number, number>(ctx as never, { account: () => 2, banner } as never, {
  name: "admin_wide",
  title: "Wide",
  load: async () => ({ ok: true, value: 0 }),
  view: () => ({ header: [], rows: Array.from({ length: 30 }, (_, i) => ({ key: i, lines: ["x".repeat(73)] })) }),
  actions: [],
});
const w = await testRender(() => <Show when={route().name === "admin_wide"}>{render({})}</Show>, { width: 80, height: 12 });
wide.open();
await Bun.sleep(5);
for (let i = 0; i < 3; i++) await w.renderOnce();
const row = w.captureCharFrame().split("\n").find((l) => l.includes("> x"))!;
out.wide = { text: row.lastIndexOf("x") + 1, bar: row.search(/[█▀▄]/) };
w.renderer.destroy();

// F-1: a screen on display is wrapped again when the terminal is resized, as the TUI part follows the renderer's width.
const r = await testRender(() => <Show when={route().name === "admin_resized"}>{render({})}</Show>, { width: 80, height: 12 });
const [cols, setCols] = createSignal(r.renderer.width);
r.renderer.on("resize", (width: number) => setCols(width));
followColumns(cols);
const resizedScreen = createReadScreen(ctx as never, { call: async () => ({ ok: true, output: { projects: [] } }) } as never, { account: () => 2 } as never, {
  name: "admin_resized",
  op: "admin_projects",
  view: () => ["y".repeat(screenTextWidth())],
});
resizedScreen.open();
const longest = async () => {
  await Bun.sleep(5);
  for (let i = 0; i < 3; i++) await r.renderOnce();
  return Math.max(...r.captureCharFrame().split("\n").map((l) => (l.match(/y+/)?.[0] ?? "").length));
};
out.rewrapped = [await longest()];
r.resize(50, 12);
(out.rewrapped as number[]).push(await longest());
followColumns();
r.renderer.destroy();

// The Projects screen, which has a frame of its own.
const projects = createReadScreen(ctx as never, { call: async () => ({ ok: true, output: { projects: [] } }) } as never, { account: () => 2 } as never, {
  name: "admin_projects",
  op: "admin_projects",
  view: () => ["Projects", "> Robot arm"],
  banner,
});
const j = await testRender(() => <Show when={route().name === "admin_projects"}>{render({})}</Show>, { width: 80, height: 12 });
projects.open();
await Bun.sleep(5);
out.projects = await bannered(j);
j.renderer.destroy();

// PA-424: at any height every row of a screen's text is reached, also under a cursor, with its days and its keys in place.
out.heightsOfText = [];
for (const [width, height] of [[80, 24], [60, 15], [60, 8]] as const) {
  const [cursor, setCursor] = createSignal(0);
  const rowsOfText = Array.from({ length: 30 }, (_, i) => `Hour ${i + 1}.`);
  const text = createScreenText("text");
  const m = await testRender(
    () => text.render({ lines: () => ["Title", "", "Days", ...rowsOfText, "Legend.", "", "First keys", "Last keys"], top: () => 3, selected: () => 3 + cursor() }),
    { width, height },
  );
  const missed: string[] = [];
  let kept = true;
  for (let i = 0; i <= rowsOfText.length; i++) {
    if (i < rowsOfText.length) setCursor(i);
    else for (let n = 0; n < 3; n++) text.scrollBy(1);
    for (let n = 0; n < 3; n++) await m.renderOnce();
    const shown = m.captureCharFrame().split("\n").map((line) => line.replace(/[█▀▄]/g, "").trim());
    if (!shown.includes(rowsOfText[i] ?? "Legend.")) missed.push(rowsOfText[i] ?? "Legend.");
    kept &&= ["Days", "First keys", "Last keys"].every((line) => shown.includes(line));
  }
  (out.heightsOfText as unknown[]).push({ size: `${width}x${height}`, missed, kept });
  m.renderer.destroy();
}

/** Draws the screen `name` at each size in turn, and returns what is on screen after a step. */
const drawAt = async (name: string, width: number, height: number) => {
  followColumns(() => width);
  const m = await testRender(() => <Show when={route().name === name}>{render({})}</Show>, { width, height });
  const on = async () => {
    await Bun.sleep(5);
    for (let i = 0; i < 3; i++) await m.renderOnce();
    return m.captureCharFrame().split("\n").map((line) => line.replace(/[█▀▄]/g, "").trim());
  };
  return { on, m };
};

// The same for an admin list: each row with its detail is reached, then the header, and the keys stay, whole.
out.lowLists = [];
// Also under a tall header and after a failed read, and with rows wider than the screen.
for (const [width, height, headers, wide, message] of [
  [80, 24, 3, "", ""],
  [80, 16, 3, "", ""],
  [60, 15, 3, "", ""],
  [60, 12, 3, "", ""],
  [60, 20, 9, "", "It could not be read. ".repeat(5)],
  [70, 12, 3, " wide".repeat(44), "It could not be read. ".repeat(5)],
] as const) {
  let refused = false;
  const people = adminListScreen<number, number>(ctx as never, { account: () => 2, banner } as never, {
    name: "admin_low",
    title: "Low",
    load: async () => (refused ? { ok: false, message } : { ok: true, value: 8 }),
    view: (n, selected) => ({
      header: Array.from({ length: headers }, (_, i) => `Header ${i + 1}.`),
      rows: Array.from({ length: n }, (_, i) => ({ key: i, lines: [`Row ${i}.${wide}`, `more ${i}.`] })),
      detail: [`Detail ${selected}.`],
    }),
    actions: ["a", "b", "c", "d", "g", "h"].map((key) => ({ id: key, key, label: "a longer action", run() {} })),
  });
  const { on, m } = await drawAt("admin_low", width, height);
  people.open();
  await on();
  if (message !== "") (refused = true), press("r");
  const missed: string[] = [];
  const check = async (...wanted: string[]) => {
    const frame = await on();
    const keys = frame.filter((line) => /a longer action|refresh|Escape/.test(line)).join(" ");
    if ((keys.match(/a longer action/g) ?? []).length !== 6 || !keys.includes("Escape: back")) missed.push("keys");
    for (const line of wanted) if (!frame.some((l) => l.startsWith(line))) missed.push(line);
  };
  for (let i = 0; i < 8; i++) {
    await check(`> Row ${i}.`, `more ${i}.`, `Detail ${i}.`);
    press("down");
  }
  for (let i = 7; i >= 0; i--) {
    await check(`> Row ${i}.`, `more ${i}.`, `Detail ${i}.`);
    press("up");
  }
  for (let i = 0; i < 20; i++) (press("up"), await m.renderOnce());
  await check("Low", "Header 1.");
  (out.lowLists as unknown[]).push({ size: `${width}x${height}`, missed });
  m.renderer.destroy();
}

// Up and Down go on past the first and the last row, and a smaller terminal brings the selected row back.
const edges = createReadScreen(ctx as never, { call: async () => ({ ok: true, output: { projects: [] } }) } as never, { account: () => 2 } as never, {
  name: "edges",
  op: "admin_projects",
  rows: () => 20,
  view: (_, at) => [...["Above 1.", "Above 2."], ...Array.from({ length: 20 }, (_, i) => `${i === at ? ">" : " "} Row ${i}.`), "Below 1.", "Below 2.", "", "Keys"],
});
{
  const { on, m } = await drawAt("edges", 60, 12);
  edges.open();
  await on();
  for (let i = 0; i < 25; i++) (press("down"), await m.renderOnce());
  const below = (await on()).includes("Below 2.");
  for (let i = 0; i < 25; i++) (press("up"), await m.renderOnce());
  const above = (await on()).includes("Above 1.");
  m.resize(60, 40);
  await on();
  for (let i = 0; i < 15; i++) press("down");
  await on();
  m.resize(60, 12);
  out.edges = { below, above, resized: (await on()).includes("> Row 15.") };
  m.renderer.destroy();
}

// The calendar's days stay above every hour, and its legend is reached past the last one.
const week = { bookings: [], blocks: [], time_zone: "America/Chicago", rules: { horizon_days: 14 } };
const calendar = createCalendarScreen(ctx as never, { call: async () => ({ ok: true, output: week }) } as never, { account: () => 2 } as never, {} as never, () => Date.parse("2026-12-14T19:45:00Z"));
{
  const { on, m } = await drawAt("calendar", 60, 15);
  calendar.open();
  let days = 0;
  let legend = false;
  for (let i = 0; i < 24; i++) {
    const frame = await on();
    if (frame.some((line) => line.startsWith("Mon 14"))) days++;
    legend ||= frame.some((line) => line.includes("the selected hour"));
    press("down");
  }
  out.calendar = { days, legend };
  m.renderer.destroy();
}
followColumns();

/** A viewer's link longer than its dialog is wide, as a drag of the mouse over its rows copies it. */
const link = `https://${"laboratory.".repeat(5)}example.edu/dashboard/open/AbC-dEf_GhIjKlMnOpQrSt`;
const l = await testRender(() => <CardView text={() => ({ title: "Link", lines: ["Before.", "", link, "", "After."], buttons: ["Close"] })} selected={() => 0} />, { width: 60, height: 20 });
await l.renderOnce();
const drawn = l.captureCharFrame().split("\n").map((row) => row.trimEnd());
const [from, to] = [drawn.findIndex((row) => row.includes("https://")), drawn.indexOf("  After.") - 2];
await l.mockMouse.drag(2, from, drawn[to]!.length, to);
out.link = { rows: to - from + 1, whole: l.renderer.getSelection()?.getSelectedText() === link };
l.renderer.destroy();
console.log(JSON.stringify(out));
process.exit(0);
