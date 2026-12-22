import type { ProjectListResponse } from "@irl/shared";
import type { ScrollBoxRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { createMemo, createSignal, For } from "solid-js";
import type { BookingInfo, BookingResponse, CalendarResponse, OwnBookingsResponse } from "../core/replies";
import { BOOKING_COPY, CALENDAR_SPAN_DAYS, bookConfirm, bookingChoices, bookScreen, cancelText, extendOptions, runningBooking, upcoming } from "../view/booking";
import type { CardText } from "../view/cards";
import { formatDay, formatHours, formatLabTime, formatLocalTime, labInstant } from "../view/time";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { showChoice } from "./profile";
import { registerScreen } from "./screen";

const SELECTED = "irl-book-selected";
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Whether a dialog is on screen. A booking question opens only when none is, so it never replaces a card, a question
 * or a prompt that opened while its data was read (PA-115).
 */
const modal = (ctx: Plugin.Context) => ctx.keymap.mode.current() === "modal";

/** Asks one question with buttons: the button pressed, or undefined when the dialog closed without one or a dialog was already open. */
export async function ask(ctx: Plugin.Context, choice: Choice, scope: Scope, text: CardText, initial: number, size: "medium" | "large" = "medium"): Promise<number | undefined> {
  if (modal(ctx)) return undefined;
  return scope.dialog(
    () =>
      new Promise((resolve) =>
        // A press closes the dialog before it chooses, so the close answers only when no choice follows at once.
        showChoice(ctx, choice, { text, initial, choose: resolve }, size, () => queueMicrotask(() => resolve(undefined))),
      ),
  );
}

/**
 * `/book` and `/extend` (section 10.1, PA-98): the person's upcoming bookings, `b` to book (the day, the start, the end
 * and the project, then a confirmation) and `c` to cancel the selected one. Everything is read and changed for the
 * account `scope` shows. `changed` runs after a booking changes. Call it from the top level of setup.
 */
export function createBookScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, changed: () => void) {
  const [shown, setShown] = createSignal<{ list: BookingInfo[]; tz: string } | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal(0);
  let scroll: ScrollBoxRenderable | undefined;
  const isOpen = () => {
    const route = ctx.ui.router.current();
    return route.type === "plugin" && route.name === "book";
  };
  const toast = (message: string, variant: "info" | "success" | "error" = "info") => ctx.ui.toast.show({ message, variant });
  /** A select, or undefined, which ends the flow, when another dialog is on screen. */
  const select = async <V,>(title: string, options: Array<{ title: string; value: V; description?: string }>, current?: V) =>
    modal(ctx) ? undefined : scope.dialog(() => ctx.ui.dialog.select<V>({ title, options, ...(current === undefined ? {} : { current }) }));

  /**
   * The calendar from `now` over the span the choices use, and the person's bookings, both read for the account shown,
   * or null after a toast. A refusal, such as the one for a signed-out window, is the toast.
   */
  async function read(): Promise<{ at: number; now: number; cal: CalendarResponse; own: OwnBookingsResponse } | null> {
    const at = scope.account();
    const now = Date.now();
    const to = now + CALENDAR_SPAN_DAYS * 24 * 3_600_000;
    const [cal, own] = await Promise.all([irl.call("calendar", { from: iso(now), to: iso(to) }), irl.call("own_bookings", {})]);
    if (scope.account() !== at) return null;
    if (!cal.ok) return (toast(cal.message, "error"), null);
    if (!own.ok) return (toast(own.message, "error"), null);
    if (at === null) return null;
    return { at, now, cal: cal.output as CalendarResponse, own: own.output as OwnBookingsResponse };
  }

  async function load(): Promise<void> {
    const at = scope.account();
    const [cal, own] = await Promise.all([irl.call("calendar", {}), irl.call("own_bookings", {})]);
    if (scope.account() !== at) return;
    const failed = !cal.ok ? cal : !own.ok ? own : null;
    setFailure(failed && !failed.ok ? failed.message : null);
    if (!cal.ok || !own.ok) return;
    const list = upcoming(own.output as OwnBookingsResponse, Date.now());
    setShown({ list, tz: (cal.output as CalendarResponse).time_zone });
    setSelected((i) => Math.max(0, Math.min(i, list.length - 1)));
  }

  /** S-02, S-17, S-26: offers only what the service would accept, from `preset` when the calendar gave a day and hour. */
  async function book(preset?: { day: string; from: number }): Promise<void> {
    const r = await read();
    if (r === null) return;
    const { at, now, cal, own } = r;
    const tz = cal.time_zone;
    const c = bookingChoices(now, tz, cal.rules, own, cal);
    const still = () => scope.account() === at;
    if (c.days.length === 0) return toast(BOOKING_COPY.nothingToBook);
    const day =
      preset?.day ??
      (await select(
        BOOKING_COPY.day,
        c.days.map((d) => ({ title: formatDay(labInstant(d, 12 * 60, tz), tz), value: d, description: BOOKING_COPY.dayLeft(c.left(d)) })),
      ));
    if (day === undefined || !still()) return;
    const starts = c.starts(day);
    if (starts.length === 0) return toast(BOOKING_COPY.nothingOnDay);
    const start = await select(
      BOOKING_COPY.start,
      starts.map((t) => ({ title: formatLocalTime(t, tz), value: t })),
      preset && starts.find((t) => t >= preset.from),
    );
    if (start === undefined || !still()) return;
    const end = await select(
      BOOKING_COPY.end,
      c.ends(start).map((e) => ({ title: formatLabTime(e, tz, start), value: e, description: formatHours(e - start) })),
    );
    if (end === undefined || !still()) return;
    // The project is optional, and a list that cannot be read only skips the question.
    const list = await irl.call("projects", {});
    const projects = list.ok ? (list.output as ProjectListResponse).projects : [];
    let project: { id: number; name: string } | null = null;
    if (projects.length > 0) {
      const picked = await select<{ id: number; name: string } | null>(BOOKING_COPY.project, [
        { title: BOOKING_COPY.noProject, value: null },
        ...projects.map((p) => ({ title: p.name, value: p })),
      ]);
      if (picked === undefined || !still()) return;
      project = picked;
    }
    const pressed = await ask(ctx, choice, scope, bookConfirm(start, end, tz, project?.name ?? null, c.left), 0);
    if (pressed !== 0 || !still()) return;
    const done = await irl.call("book", { user_id: at, start_at: iso(start), end_at: iso(end), ...(project ? { project_id: project.id } : {}) });
    // A refusal is read again too: it usually means the calendar changed.
    changed();
    if (!done.ok) return toast(done.message, "error");
    toast(BOOKING_COPY.booked(start, end, tz), "success");
  }

  /** Asks first, with "Keep it" selected (PA-108). */
  async function cancel(b: BookingInfo, tz: string): Promise<void> {
    if (b.state === "unknown") return toast(BOOKING_COPY.stateUnknown, "error");
    const at = scope.account();
    const pressed = await ask(ctx, choice, scope, cancelText(b, tz), 1);
    if (pressed !== 0 || at === null || scope.account() !== at) return;
    const r = await irl.call("cancel_booking", { user_id: at, id: b.id });
    changed();
    if (!r.ok) return toast(r.message, "error");
    toast(BOOKING_COPY.cancelled, "success");
  }

  /** S-06 and PA-98: end times in steps, up to the next booking, maintenance, the horizon or the day's cap. */
  async function extend(): Promise<void> {
    const r = await read();
    if (r === null) return;
    const { at, now, cal, own } = r;
    const b = runningBooking(own, now);
    if (b === null) return toast(BOOKING_COPY.noRunning);
    if (b.state === "unknown") return toast(BOOKING_COPY.stateUnknown, "error");
    const currentEnd = Date.parse(b.end_at);
    const ends = bookingChoices(now, cal.time_zone, cal.rules, own, cal).ends(currentEnd);
    if (ends.length === 0) return toast(BOOKING_COPY.cannotExtend);
    const end = await select(BOOKING_COPY.extend, extendOptions(ends, cal.time_zone, currentEnd));
    if (end === undefined || scope.account() !== at) return;
    const done = await irl.call("extend", { user_id: at, id: b.id, end_at: iso(end) });
    changed();
    if (!done.ok) return toast(done.message, "error");
    toast(BOOKING_COPY.extended(Date.parse((done.output as BookingResponse).booking.end_at), cal.time_zone, now), "success");
  }

  function move(step: number): void {
    const n = shown()?.list.length ?? 0;
    if (n === 0) return;
    setSelected((i) => Math.max(0, Math.min(n - 1, i + step)));
    scroll?.scrollChildIntoView(SELECTED);
  }

  const keys: Plugin.KeymapCommand[] = [
    { id: "irl.book.down", bind: "down", run: () => move(1) },
    { id: "irl.book.up", bind: "up", run: () => move(-1) },
    { id: "irl.book.new", title: "Book the machine", bind: "b", run: () => void book() },
    {
      id: "irl.book.cancel",
      title: "Cancel the booking",
      bind: "c",
      run: () => {
        const s = shown();
        const b = s?.list[selected()];
        if (s == null || b === undefined) return false;
        void cancel(b, s.tz);
      },
    },
  ];

  const view = () => {
    const f = failure();
    if (f !== null) return [f, "", "Escape: back"];
    const s = shown();
    return s === null ? [] : bookScreen(s.list, s.tz, selected());
  };
  // The selected row is the third line: the title and a blank line come first.
  const render = () => {
    const lines = createMemo(view);
    return (
      <scrollbox flexGrow={1} ref={(r: ScrollBoxRenderable) => (scroll = r)}>
        <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1}>
          <For each={lines()}>{(line, i) => <text id={shown() !== null && i() === selected() + 2 ? SELECTED : undefined}>{line}</text>}</For>
        </box>
      </scrollbox>
    );
  };
  const screen = registerScreen(ctx, "book", render, keys);

  const reset = () => {
    setShown(null);
    setFailure(null);
    setSelected(0);
  };
  return {
    /** `/book` opens the list and asks at once for a new booking. */
    open() {
      reset();
      screen.open();
      void load();
      void book();
    },
    book,
    cancel,
    extend,
    /** Reads the list again, if it is on screen. */
    refresh: () => void (isOpen() && load()),
    /** A change of account drops what was read and reads again. */
    account() {
      reset();
      if (isOpen()) void load();
    },
    unregister: screen.unregister,
  };
}
