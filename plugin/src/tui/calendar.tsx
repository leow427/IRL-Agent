import type { Plugin } from "@opencode/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import { createMemo, createSignal, For } from "solid-js";
import type { CalendarResponse } from "../core/replies";
import { calendarScreen, moveView, openView, SLOTS, slotDetails, slotItems, type View } from "../view/calendar";
import { addDays, labDay, labInstant } from "../view/time";
import type { createBookScreen } from "./book";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { registerScreen } from "./screen";

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * `/calendar` (S-19, V-06): 12 hours of the week in the lab's time zone, from today. Arrows move the cursor, and the
 * rows move with it past the top or bottom row. `[` and `]` change the week, `b` books from the cursor's hour, `c`
 * cancels the person's own booking there, and Enter shows the hour's bookings. Everything is read for the account `scope` shows. Call it from the top level of setup.
 */
export function createCalendarScreen(ctx: Plugin.Context, irl: IrlClient, scope: Scope, book: ReturnType<typeof createBookScreen>) {
  const [shown, setShown] = createSignal<{ cal: CalendarResponse; start: string } | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [view, setView] = createSignal<View>(openView(8));
  let week = 0;
  let zone: string | null = null;
  /** Whether the view still goes to the lab's current hour, once the lab's zone is known. */
  let place = false;
  const isOpen = () => {
    const route = ctx.ui.router.current();
    return route.type === "plugin" && route.name === "calendar";
  };

  /** Reads the week `week` weeks after today's, on the lab's days, and drops what arrives after another account signed in. */
  async function load(): Promise<void> {
    const at = scope.account();
    // The lab's zone comes with every calendar, so the first read learns it.
    if (zone === null) {
      const first = await irl.call("calendar", {});
      if (scope.account() !== at) return;
      if (!first.ok) return void setFailure(first.message);
      zone = (first.output as CalendarResponse).time_zone;
    }
    const tz = zone;
    if (place) {
      place = false;
      const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(Date.now()));
      setView(openView(hour));
    }
    const start = addDays(labDay(Date.now(), tz), 7 * week);
    const r = await irl.call("calendar", { from: iso(labInstant(start, 0, tz)), to: iso(labInstant(addDays(start, 7), 0, tz)) });
    if (scope.account() !== at) return;
    setFailure(r.ok ? null : r.message);
    if (r.ok) setShown({ cal: r.output as CalendarResponse, start });
  }

  const here = () => {
    const s = shown();
    if (s === null) return null;
    const v = view();
    return { ...s, c: v.cursor, day: addDays(s.start, v.cursor.day), hour: v.fromHour + v.cursor.slot };
  };
  const move = (days: number, hours: number) => void setView((v) => moveView(v, days, hours));
  /** The horizon's last week is the last one with anything to book. */
  const turn = (step: number) => {
    const s = shown();
    const next = week + step;
    if (s === null || next < 0 || next * 7 > s.cal.rules.horizon_days) return;
    week = next;
    void load();
  };

  const keys: Plugin.KeymapCommand[] = [
    { id: "irl.calendar.left", bind: "left", run: () => move(-1, 0) },
    { id: "irl.calendar.right", bind: "right", run: () => move(1, 0) },
    { id: "irl.calendar.up", bind: "up", run: () => move(0, -1) },
    { id: "irl.calendar.down", bind: "down", run: () => move(0, 1) },
    { id: "irl.calendar.previous", title: "Previous week", bind: "[", run: () => turn(-1) },
    { id: "irl.calendar.next", title: "Next week", bind: "]", run: () => turn(1) },
    {
      id: "irl.calendar.book",
      title: "Book from this hour",
      bind: "b",
      run: () => {
        const h = here();
        if (h === null) return false;
        void book.book({ day: h.day, from: labInstant(h.day, h.hour * 60, h.cal.time_zone) });
      },
    },
    {
      id: "irl.calendar.cancel",
      title: "Cancel your booking",
      bind: "c",
      run: () => {
        const h = here();
        const own = h && slotItems(h.cal, h.day, h.hour).bookings.find((b) => b.yours);
        if (!h || !own) return false;
        void book.cancel(own, h.cal.time_zone);
      },
    },
    {
      id: "irl.calendar.details",
      title: "The hour's bookings",
      bind: "return",
      run: () => {
        const h = here();
        if (h === null) return false;
        const d = slotDetails(h.cal, h.start, h.c.day, h.hour);
        void scope.dialog(() => ctx.ui.dialog.alert({ title: d.title, message: d.lines.join("\n") }));
      },
    },
  ];

  /** `width` is the columns of text inside the screen's padding. */
  const screenLines = (width: number) => {
    const f = failure();
    if (f !== null) return [f, "", "Escape: back"];
    const s = shown();
    const v = view();
    return s === null ? [] : calendarScreen(s.cal, s.start, { fromHour: v.fromHour, toHour: v.fromHour + SLOTS }, v.cursor, width);
  };
  const render = () => {
    const terminal = useTerminalDimensions();
    // A plugin route takes the terminal's full width. The text keeps two columns free on each side, as other screens do.
    const lines = createMemo(() => screenLines(terminal().width - 4));
    return (
      <box flexDirection="column" paddingLeft={2} paddingTop={1}>
        <For each={lines()}>{(line) => <text>{line}</text>}</For>
      </box>
    );
  };
  const screen = registerScreen(ctx, "calendar", render, keys);

  const reset = () => {
    setShown(null);
    setFailure(null);
  };
  return {
    /** Opens on today's week, the cursor on today at the lab's current hour. */
    open() {
      reset();
      week = 0;
      place = true;
      screen.open();
      void load();
    },
    refresh: () => void (isOpen() && load()),
    account() {
      reset();
      if (isOpen()) void load();
    },
    unregister: screen.unregister,
  };
}
