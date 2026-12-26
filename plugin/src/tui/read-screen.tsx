import type { Plugin } from "@opencode/plugin/tui";
import { createMemo, createSignal } from "solid-js";
import type { RpcOps } from "../rpc-ops";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { createScreenText, registerScreen } from "./screen";
import type { TextEditor } from "./text-editor";

export type Read<T> = { ok: true; value: T } | { ok: false; code?: string; message: string };
/** What a screen read, and the account it was read for. */
export type Shown<T> = { at: number; value: T };

/** Reads one operation, for a reader's `read`. */
export async function readOp<K extends keyof RpcOps>(irl: IrlClient, op: K, input: RpcOps[K]["input"]): Promise<Read<RpcOps[K]["output"]>> {
  const r = await irl.call(op, input);
  return r.ok ? { ok: true, value: r.output } : r;
}

/**
 * What a screen reads from the service, for the account `scope` shows (PA-117). Only the newest read counts: an older
 * one that answers later is dropped, and so is one that answers after the account changed. `take` runs with each value
 * just before it is shown.
 */
export function createReader<T>(scope: Scope, read: () => Promise<Read<T>>, take: (value: T) => void = () => {}) {
  const [shown, setShown] = createSignal<Shown<T> | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  /** Whether the newest read has not answered. */
  const [reading, setReading] = createSignal(false);
  let newest = 0;
  return {
    shown,
    failure,
    reading,
    /** What the screen shows, for the keys that act on it: null while it shows only why it could not read. */
    onScreen: () => (failure() === null ? shown() : null),
    /** Answers what was read, also when a newer read is shown in its place, or null when the account changed. */
    async load(): Promise<Read<T> | null> {
      const at = scope.account();
      const mine = ++newest;
      setReading(true);
      const r = await read();
      if (mine === newest) setReading(false);
      if (scope.account() !== at) return null;
      if (mine !== newest) return r;
      setFailure(r.ok ? null : r.message);
      // With no account known yet, the state that names it reads again.
      if (r.ok && at !== null) {
        take(r.value);
        setShown({ at, value: r.value });
      }
      return r;
    },
    /** The lines in place of the screen's own while there is nothing to show, else null. */
    waiting(): string[] | null {
      const f = failure();
      if (f === null && shown() !== null) return null;
      return [f === null || reading() ? "Loading…" : f, "", "r: refresh · Escape: back"];
    },
    reset() {
      newest++;
      setReading(false);
      setShown(null);
      setFailure(null);
    },
  };
}

/**
 * A screen that shows what `load` reads for the account of `scope`. With `rows`, Up and Down move a selection, which
 * `view` marks with `>` at the start of its line or names as `selectedRow`, and otherwise they scroll. `keys` are the
 * screen's own keys, beside `r`, which reads again. An `editor` is drawn in place of the text while it edits. Call it
 * from the top level of setup, as `registerScreen` needs.
 */
export function readScreen<T>(
  ctx: Plugin.Context,
  scope: Scope,
  o: {
    name: string;
    load(): Promise<Read<T>>;
    view(value: T, selected: number): string[] | { lines: string[]; selectedRow: number | null };
    /** Drawn in the blank line at the top, so that it moves nothing. */
    banner?: () => string;
    rows?(value: T): number;
    /** Names a row, for a list that reads by itself: the selection then follows its row when others appear above it. */
    rowKey?(value: T, row: number): unknown;
    keys?(s: { shown: () => Shown<T> | null; selected: () => number; load: () => Promise<Read<T> | null> }): Plugin.KeymapCommand[];
    editor?: TextEditor;
  },
) {
  const { name, editor } = o;
  const [selected, setSelected] = createSignal(0);
  const reader = createReader(scope, o.load, (value) => {
    const n = o.rows?.(value) ?? 1;
    const was = shown();
    const key = was && o.rowKey?.(was.value, selected());
    const same = key == null ? -1 : Array.from({ length: n }, (_, i) => o.rowKey!(value, i)).indexOf(key);
    setSelected((i) => (same >= 0 ? same : Math.max(0, Math.min(i, n - 1))));
  });
  const { shown, onScreen, load } = reader;
  const text = createScreenText(name);

  function move(step: number): void {
    const s = onScreen();
    const to = selected() + step;
    // Past the first or the last row the text scrolls, so the lines around the rows are reached too.
    if (s === null || !o.rows || to < 0 || to >= o.rows(s.value)) return text.scrollBy(step);
    setSelected(to);
    text.reveal();
  }

  const keys: Plugin.KeymapCommand[] = [
    { id: `irl.${name}.down`, bind: "down", run: () => move(1) },
    { id: `irl.${name}.up`, bind: "up", run: () => move(-1) },
    ...text.pageKeys,
    { id: `irl.${name}.refresh`, title: "Refresh", bind: "r", run: () => void load() },
    ...(o.keys?.({ shown: onScreen, selected, load }) ?? []),
  ];
  const render = () => {
    const view = createMemo(() => {
      const waiting = reader.waiting();
      if (waiting !== null) return { lines: waiting, selectedRow: null };
      const v = o.view(shown()!.value, selected());
      return Array.isArray(v) ? { lines: v, selectedRow: o.rows ? v.findIndex((l) => l.startsWith(">")) : null } : v;
    });
    return text.render({ lines: () => view().lines, selected: () => view().selectedRow, banner: o.banner });
  };
  const screen = registerScreen(ctx, name, editor?.over(render) ?? render, editor?.keys(name, keys) ?? keys, editor?.escape);
  const reset = () => (reader.reset(), setSelected(0));
  return {
    /** Answers with the read it starts. */
    open(): Promise<Read<T> | null> {
      reset();
      screen.open();
      return load();
    },
    load,
    isOpen: screen.isOpen,
    /** Reads again, if the screen is on screen. */
    refresh: () => void (screen.isOpen() && load()),
    /** A change of account drops what was read and an edit in progress, and reads again, if the screen is on screen. */
    account() {
      editor?.drop();
      reset();
      if (screen.isOpen()) void load();
    },
    unregister: screen.unregister,
  };
}

/** A `readScreen` of what one operation reads. */
export const createReadScreen = <K extends "usage" | "devices" | "notice" | "admin_projects" | "profile" | "memory">(
  ctx: Plugin.Context,
  irl: IrlClient,
  scope: Scope,
  { op, ...o }: Omit<Parameters<typeof readScreen<RpcOps[K]["output"]>>[2], "load"> & { op: K },
) => readScreen<RpcOps[K]["output"]>(ctx, scope, { ...o, load: () => readOp(irl, op, {} as RpcOps[K]["input"]) });
