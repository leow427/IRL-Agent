import type { Plugin } from "@opencode/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal } from "solid-js";
import type { CalendarResponse } from "../core/replies";
import { calendarScreen, moveView, openView, SLOTS, slotDetails, slotItems, type View } from "../view/calendar";
import { addDays, labDay, labInstant } from "../view/time";
import type { createBookScreen } from "./book";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { createReader, readOp } from "./read-screen";
import { createScreenText, registerScreen } from "./screen";

const iso = (ms: number) => new Date(ms).toISOString();
/** Another person's booking that is not the next one changes no status, so the screen reads again by itself. */
const REFRESH_MS = 60_000;

/**
 * `/calendar` (S-19, V-06): 12 hours of the week in the lab's time zone, from today. Arrows move the cursor, and the
 * rows move with it past the top or bottom row. `[` and `]` change the week, `b` books from the cursor's hour, `c`
 * cancels the person's own booking there, Enter shows the hour's bookings and `r` reads again. Everything is read for the
 * account `scope` shows, and `now` is the service's clock. Call it from the top level of setup.
 */
export function createCalendarScreen(ctx: Plugin.Context, irl: IrlClient, scope: Scope, book: ReturnType<typeof createBookScreen>, now: () => number) {
  const [view, setView] = createSignal<View>(openView(8));
  let week = 0;
  let zone: string | null = null;
  /** Whether the view still goes to the lab's current hour, once the lab's zone is known. */
  let place = false;
  /** The lab's day of the last read. */
  let today: string | null = null;
  /** After midnight in the lab the first day is the next one, and the cursor stays on its date. */
  const follow = (day: string) => {
    if (today !== null) setView(moveView(view(), (Date.parse(today) - Date.parse(day)) / 86_400_000, 0));
    today = day;
  };
  /** The week `week` weeks after today's, on the lab's days. */
  const { shown, onScreen, reading, load, waiting, reset } = createReader<{ cal: CalendarResponse; start: string; today: string }>(scope, async () => {
    // The lab's zone comes with every calendar, so the first read learns it.
    if (zone === null) {
      const first = await readOp(irl, "calendar", {});
      if (!first.ok) return first;
      zone = first.value.time_zone;
    }
    const tz = zone;
    if (place) {
      place = false;
      const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(now()));
      setView(openView(hour));
    }
    const day = labDay(now(), tz);
    const start = addDays(day, 7 * week);
    const r = await readOp(irl, "calendar", { from: iso(labInstant(start, 0, tz)), to: iso(labInstant(addDays(start, 7), 0, tz)) });
    return r.ok ? { ok: true, value: { cal: r.value, start, today: day } } : r;
  }, (v) => follow(v.today));
  const text = createScreenText("calendar");

  const here = () => {
    const s = onScreen()?.value;
    if (s === undefined) return null;
    const v = view();
    return { ...s, c: v.cursor, day: addDays(s.start, v.cursor.day), hour: v.fromHour + v.cursor.slot };
  };
  const move = (days: number, hours: number) => {
    if (waiting() !== null) return text.scrollBy(hours);
    const from = view();
    const to = moveView(from, days, hours);
    setView(to);
    text.reveal();
    // Past the day's first or last hour the text scrolls, so the legend is reached too.
    if (hours !== 0 && Bun.deepEquals(from, to)) text.scrollBy(hours);
  };
  /** The horizon's last week is the last one with anything to book. */
  const turn = (step: number) => {
    const s = shown()?.value;
    const next = week + step;
    if (s === undefined || next < 0 || next * 7 > s.cal.rules.horizon_days) return;
    week = next;
    void load();
  };

  const keys: Plugin.KeymapCommand[] = [
    { id: "irl.calendar.left", bind: "left", run: () => move(-1, 0) },
    { id: "irl.calendar.right", bind: "right", run: () => move(1, 0) },
    { id: "irl.calendar.up", bind: "up", run: () => move(0, -1) },
    { id: "irl.calendar.down", bind: "down", run: () => move(0, 1) },
    ...text.pageKeys,
    { id: "irl.calendar.refresh", title: "Refresh", bind: "r", run: () => void load() },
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

  const render = () => {
    const terminal = useTerminalDimensions();
    // A plugin route takes the terminal's full width. The text keeps two columns free on each side, as other screens do.
    const lines = () => {
      const s = shown()?.value;
      const v = view();
      return waiting() ?? calendarScreen(s!.cal, s!.start, { fromHour: v.fromHour, toHour: v.fromHour + SLOTS }, v.cursor, terminal().width - 4);
    };
    // The title, a blank line and the days stay in place above the hours.
    const top = () => (waiting() === null ? lines().indexOf("") + 2 : 0);
    return text.render({ lines, top, selected: () => top() + view().cursor.slot });
  };
  const screen = registerScreen(ctx, "calendar", render, keys);
  // Never over a read that has not answered, so its failure is shown.
  const timer = setInterval(() => void (screen.isOpen() && !reading() && load()), REFRESH_MS);

  return {
    /** Opens on today's week, the cursor on today at the lab's current hour. */
    open() {
      reset();
      week = 0;
      place = true;
      screen.open();
      void load();
    },
    refresh: () => void (screen.isOpen() && load()),
    account() {
      reset();
      if (screen.isOpen()) void load();
    },
    unregister: () => (clearInterval(timer), screen.unregister()),
  };
}
