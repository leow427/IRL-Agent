import type { ScrollBoxRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, createSignal, For, on } from "solid-js";
import type { RpcOps } from "../rpc-ops";
import { screenTextWidth } from "../view/profile";
import { type AdminListRow, keyLines, rowTextWidth } from "../view/table";
import { wrapText } from "../view/width";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { createReader, type Read, readOp } from "./read-screen";
import { modal, registerScreen } from "./screen";
import type { TextEditor } from "./text-editor";

/** Reads one operation for an admin list's `load`. A service that cannot be reached is named with the key that tries again. */
export async function read<K extends keyof RpcOps>(irl: IrlClient, op: K, input: RpcOps[K]["input"]): Promise<Read<RpcOps[K]["output"]>> {
  const r = await readOp(irl, op, input);
  return !r.ok && r.code === "network" ? { ok: false, message: "Could not reach the lab service. Press r to try again." } : r;
}

/**
 * What an action acts on: what was read, the account `at` it was read for, and the selected row's key. `reload` reads
 * again, and with `top` starts the next read that succeeds at its first row, or its first line without rows. `say` shows a
 * refusal as an error toast. `isOpen` is whether the admin is still on the list.
 */
export type ListCtx<T, K> = { data: T; at: number; selected: K | null; reload(o?: { top?: boolean }): Promise<Read<T> | null>; say(message: string): void; isOpen(): boolean };

/**
 * A key of the list, the command `irl.{name}.{id}`. `run` returns false when the action does not apply, so the key
 * passes on. Enter's menu lists the actions that act on the selected row, those with `row`.
 */
export interface ListAction<T, K> {
  id: string;
  key: string;
  label: string;
  row?: true;
  /** Whether the action applies to what was read. Without it, its key is not shown and passes on. */
  when?(data: T): boolean;
  run(c: ListCtx<T, K>): void | false;
}

/** The rows Page Up and Page Down move the selection by. */
const PAGE = 10;
/** Below this many rows the lines above and below the rows scroll with them, so that rows and keys fit (PA-424). */
const LOW_ROWS = 24;

/**
 * The list screen of `/admin` (PA-217, PA-223), which reads with `createReader`, tied to the account of `scope`: a
 * change of account drops what was read and reads again. It keeps the last data when a read fails, with the reason
 * below the rows, and its selection follows the row's key. The rows scroll between the header and the keys, and a view
 * without rows scrolls whole. Enter runs `enter`, or opens the selected row's actions. Call it from the top level of
 * setup, as `registerScreen` needs.
 */
export function adminListScreen<T, K extends number | string | object>(
  ctx: Plugin.Context,
  scope: Scope,
  spec: {
    name: string;
    title: string;
    load(): Promise<Read<T>>;
    /** `header` and `detail` lines are at most `screenTextWidth()` columns. */
    view(data: T, selected: K | null): { header: string[]; rows: AdminListRow<K>[]; detail?: string[] };
    actions: ListAction<T, K>[];
    enter?: Pick<ListAction<T, K>, "label" | "run">;
    /** Drawn in place of the list while it edits. The list's keys pass on to it meanwhile. */
    editor?: TextEditor;
  },
) {
  /** The selected row's key, and its place among the rows, which is kept when the row is gone. */
  const [picked, setPicked] = createSignal<{ key: K; index: number } | null>(null);
  /** The box of the selected row with the headings directly above it, and its detail in a low terminal, and the row alone. */
  const SELECTED = `irl-${spec.name}-selected`;
  const ROW = `irl-${spec.name}-row`;
  let scroll: ScrollBoxRenderable | undefined;
  /** Whether the terminal is low. The screen reads its height once it is drawn. */
  let low = () => false;
  /** Whether the next read that succeeds selects its first row. */
  let toTop = false;
  const reader = createReader(scope, spec.load, () => {
    const c = current();
    if (toTop) {
      setPicked(null);
      if (c?.selected === null) scroll?.scrollTo(0);
    } else if (c !== null && c.selected !== null) setPicked({ key: c.selected, index: c.index });
    toTop = false;
  });
  const { shown } = reader;

  /** The view, the rows the selection moves over and the one selected now, or null when nothing is read. */
  function current() {
    const s = shown();
    if (s === null) return null;
    const p = picked();
    const choices = (v: ReturnType<typeof spec.view>) => v.rows.filter((r) => r.key !== null);
    let view = spec.view(s.value, p?.key ?? null);
    let index = p === null ? -1 : choices(view).findIndex((r) => Bun.deepEquals(r.key, p.key));
    if (index < 0) {
      index = Math.max(0, Math.min(p?.index ?? 0, choices(view).length - 1));
      view = spec.view(s.value, choices(view)[index]?.key ?? null);
    }
    const row = choices(view)[index];
    return { ...view, at: s.at, data: s.value, choices: choices(view), index, row, selected: row?.key ?? null };
  }

  function load(o: { top?: boolean } = {}): Promise<Read<T> | null> {
    if (o.top) toTop = true;
    return reader.load();
  }

  /**
   * Scrolls the selected row into view with its headings, or from its first line when they do not all fit. OpenTUI keeps
   * one such request until the next layout, and its default alignment does nothing for a box as tall as the area.
   */
  function reveal(): void {
    const { headings, selected, detail } = draw();
    if (scroll === undefined || selected.length === 0) return;
    const spare = scroll.viewport.height - headings.length - selected.length - detail.length;
    scroll.scrollChildIntoView(spare < 0 ? ROW : SELECTED, spare > 0 ? undefined : { align: "start" });
  }

  function move(rows: number, lines: () => void): void {
    const c = current();
    if (c === null || c.selected === null) return lines();
    const index = Math.max(0, Math.min(c.choices.length - 1, c.index + rows));
    // Past the first or the last row the list scrolls, so the lines around the rows are reached too.
    if (index === c.index) return lines();
    setPicked({ key: c.choices[index]!.key!, index });
    reveal();
  }

  const rowActions = spec.actions.filter((a) => a.row);
  const listCtx = (): ListCtx<T, K> | null => {
    const c = current();
    return c && { data: c.data, at: c.at, selected: c.selected, reload: load, say: (m) => ctx.ui.toast.show({ message: m, variant: "error" }), isOpen: screen.isOpen };
  };
  const run = (action: Pick<ListAction<T, K>, "run" | "when">) => {
    const c = listCtx();
    return c === null || action.when?.(c.data) === false ? false : action.run(c);
  };
  /** The menu acts on the row it was opened for, whatever is read meanwhile. */
  async function menu(c: ListCtx<T, K>): Promise<void> {
    const options = rowActions.map((a) => ({ title: `${a.key}: ${a.label}`, value: a }));
    const action = await scope.dialog(() => ctx.ui.dialog.select({ title: spec.title, options }));
    if (action !== undefined && scope.account() === c.at) action.run(c);
  }
  const enter = spec.enter ?? {
    label: "actions",
    run: (c: ListCtx<T, K>) => {
      if (c.selected === null || rowActions.length === 0 || modal(ctx)) return false;
      void menu(c);
    },
  };

  const id = (action: string) => `irl.${spec.name}.${action}`;
  const { editor } = spec;
  const listKeys: Plugin.KeymapCommand[] = [
    { id: id("down"), bind: "down", run: () => move(1, () => scroll?.scrollBy(1)) },
    { id: id("up"), bind: "up", run: () => move(-1, () => scroll?.scrollBy(-1)) },
    { id: id("page_down"), bind: "pagedown", run: () => move(PAGE, () => scroll?.scrollBy(1, "viewport")) },
    { id: id("page_up"), bind: "pageup", run: () => move(-PAGE, () => scroll?.scrollBy(-1, "viewport")) },
    { id: id("enter"), title: enter.label, bind: "return", run: () => run(enter) },
    { id: id("refresh"), title: "refresh", bind: "r", run: () => void load() },
    ...spec.actions.map((a) => ({ id: id(a.id), title: a.label, bind: a.key, run: () => run(a) })),
  ];

  /** The lines above the scrolling area, those in it before, of and after the selected row's box, and those below it. */
  const draw = () => {
    const c = current();
    const m = reader.failure();
    const hasRow = c !== null && c.selected !== null;
    const header = [spec.title, "", ...(c?.header ?? (m === null || reader.reading() ? ["Loading…"] : []))];
    // Wrapped here and not by the terminal, so that `reveal` counts every line of a row wider than the screen.
    const rows = (c?.rows ?? []).map((r) => ({ ...r, lines: r.lines.flatMap((l) => wrapText(l, rowTextWidth())) }));
    const i = c?.rows.indexOf(c.row!) ?? -1;
    const plain = (list: typeof rows) => list.flatMap((r) => r.lines.map((l) => `  ${l}`));
    const selected = hasRow ? rows[i]!.lines.map((l, n) => (n === 0 ? `> ${l}` : `  ${l}`)) : [];
    // The selection cannot reach a heading, so the headings directly above the selected row are shown with it.
    const h = rows.slice(0, Math.max(0, i)).findLastIndex((r) => r.key !== null) + 1;
    const headings = hasRow ? plain(rows.slice(h, i)) : [];
    const [before, after] = hasRow ? [plain(rows.slice(0, h)), plain(rows.slice(i + 1))] : [[...header, ...plain(rows)], []];
    const top = hasRow ? header : [];
    if (low()) before.unshift(...top.splice(0));
    const detail = c?.detail ?? [];
    const gap = low() ? [] : [""];
    const hints = [
      ...(c === null ? [] : [hasRow ? "Up and Down: select" : "Up and Down: scroll"]),
      ...(hasRow && (spec.enter || rowActions.length > 0) ? [`Enter: ${enter.label}`] : []),
      ...(c === null ? [] : spec.actions.filter((a) => (hasRow || !a.row) && a.when?.(c.data) !== false).map((a) => `${a.key}: ${a.label}`)),
      "r: refresh",
      "Escape: back",
    ];
    const foot = [...(low() || detail.length === 0 ? [] : ["", ...detail]), ...(m === null ? [] : [...gap, ...wrapText(m, screenTextWidth())]), ...gap, ...keyLines(hints)];
    return { top, before, headings, selected, detail: low() ? detail : [], after, foot, key: c?.selected };
  };
  const renderList = () => {
    const terminal = useTerminalDimensions();
    low = () => terminal().height < LOW_ROWS;
    // Built once per change and read by every row.
    const drawn = createMemo(draw);
    // A filter or a refresh can move the selected row, change its lines or select another. Only that scrolls, so a status
    // that arrives does not undo the mouse wheel. A new size, as of the keys below, or a new visit scrolls too.
    const place = createMemo(
      () => [drawn().before.length, drawn().headings.length, drawn().selected.length, drawn().detail.length, drawn().key],
      undefined,
      { equals: (a, b) => Bun.deepEquals(a, b) },
    );
    createEffect(on(place, reveal));
    return (
      // One column on the right: the scroll bar takes the column after the gap that follows the text (O-1).
      <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={1}>
        <box flexDirection="column" flexShrink={0}>
          {/* Always one row, so an alert that comes or goes moves nothing. */}
          <text>{scope.banner()}</text>
          <For each={drawn().top}>{(line) => <text>{line}</text>}</For>
        </box>
        <scrollbox flexGrow={1} onSizeChange={reveal} ref={(r: ScrollBoxRenderable) => (scroll = r)}>
          <box flexDirection="column">
            <For each={drawn().before}>{(line) => <text>{line}</text>}</For>
            <box id={SELECTED} flexDirection="column">
              <For each={drawn().headings}>{(line) => <text>{line}</text>}</For>
              <box id={ROW} flexDirection="column">
                <For each={drawn().selected}>{(line) => <text>{line}</text>}</For>
              </box>
              <For each={drawn().detail}>{(line) => <text>{line}</text>}</For>
            </box>
            <For each={drawn().after}>{(line) => <text>{line}</text>}</For>
          </box>
        </scrollbox>
        <box flexDirection="column" flexShrink={0}>
          <For each={drawn().foot}>{(line) => <text>{line}</text>}</For>
        </box>
      </box>
    );
  };
  const screen = registerScreen(ctx, spec.name, editor?.over(renderList) ?? renderList, editor?.keys(spec.name, listKeys) ?? listKeys, editor?.escape);
  const reset = () => (reader.reset(), setPicked(null));
  return {
    open() {
      reset();
      screen.open();
      void load();
    },
    /** A change of account drops what was read and reads again, if the screen is on screen. */
    account() {
      editor?.drop();
      reset();
      if (screen.isOpen()) void load();
    },
    /** Whether the screen is on screen. */
    isOpen: screen.isOpen,
    /** Reads again for a timer: only on screen, and never over a read that has not answered, so its failure is shown. Returns whether it reads. */
    refresh: (): boolean => screen.isOpen() && !reader.reading() && (void load(), true),
    /** Reads again, also while another screen is over it. */
    reload: () => void load(),
    unregister: screen.unregister,
  };
}
