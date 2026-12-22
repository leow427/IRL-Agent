import type { ProjectListResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { BookingInfo, BookingResponse, CalendarResponse, OwnBookingsResponse } from "../core/replies";
import { BOOKING_COPY, CALENDAR_SPAN_DAYS, bookConfirm, bookingChoices, bookScreen, cancelText, extendOptions, runningBooking, upcoming } from "../view/booking";
import type { CardText } from "../view/cards";
import { formatDay, formatHours, formatLabTime, formatLocalTime, labInstant } from "../view/time";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { showChoice } from "./profile";
import { type Read, readOp, readScreen } from "./read-screen";
import { modal } from "./screen";

/** A read that takes longer than this is said, since no dialog shows meanwhile. */
const SLOW_MS = 500;
const iso = (ms: number) => new Date(ms).toISOString();

/** What `/book` reads: the calendar from `now` over the span the choices use, and the person's bookings. */
type Data = { now: number; cal: CalendarResponse; own: OwnBookingsResponse; list: BookingInfo[] };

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
 * account `scope` shows. `changed` runs after a booking changes, and `now` is the service's clock. Call it from the top
 * level of setup.
 */
export function createBookScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, changed: () => void, now: () => number) {
  const toast = (message: string, variant: "info" | "success" | "error" = "info") => ctx.ui.toast.show({ message, variant });
  /** The answer to a question. When another dialog took its place, a toast says why nothing follows. */
  async function answered<V>(at: number | null, question: Promise<V | undefined>): Promise<V | undefined> {
    const v = await question;
    if (scope.account() !== at) return undefined;
    // The host shows the dialog that closed this one a moment later.
    if (v === undefined) setTimeout(() => modal(ctx) && toast(BOOKING_COPY.interrupted), 0);
    return v;
  }
  const select = <V,>(at: number, title: string, options: Array<{ title: string; value: V; description?: string }>, current?: V) =>
    answered(at, modal(ctx) ? Promise.resolve(undefined) : scope.dialog(() => ctx.ui.dialog.select<V>({ title, options, ...(current === undefined ? {} : { current }) })));

  /** Waits for a read, and says so when it is slow. */
  async function waited<T>(reading: Promise<T>): Promise<T> {
    const slow = setTimeout(() => toast(BOOKING_COPY.reading), SLOW_MS);
    return reading.finally(() => clearTimeout(slow));
  }
  /**
   * What the choices are made from, or null after a toast. A refusal, such as the one for a signed-out window, is the
   * toast. Nothing is said to an account that signed in meanwhile, and nothing is asked once the person left the screen,
   * so `reading` covers every read before the first question.
   */
  async function read(reading: Promise<Read<Data> | null>): Promise<(Data & { at: number }) | null> {
    const at = scope.account();
    const place = () => JSON.stringify(ctx.ui.router.current());
    const from = place();
    const r = await waited(reading);
    if (place() !== from) return null;
    if (r?.ok === false) return (toast(r.message, "error"), null);
    if (at === null) return (toast(BOOKING_COPY.notReady), null);
    if (scope.account() !== at) return null;
    return r && { at, ...r.value };
  }

  /** The booking or extension under way: one at a time, until its last request answers. */
  let running: object | null = null;
  async function once(flow: () => Promise<void>): Promise<void> {
    if (running !== null) return toast(BOOKING_COPY.busy);
    const mine = (running = {});
    await flow().finally(() => void (running === mine && (running = null)));
  }

  /** S-02, S-17, S-26: offers only what the service would accept, from `preset` when the calendar gave a day and hour. */
  async function choose(reading: Promise<Read<Data> | null>, preset?: { day: string; from: number }): Promise<void> {
    // Read with the calendar, so that no question waits for it.
    const listing = irl.call("projects", {});
    const r = await read(Promise.all([reading, listing]).then(([data]) => data));
    if (r === null) return;
    const { at, cal, own } = r;
    const list = await listing;
    const tz = cal.time_zone;
    const c = bookingChoices(r.now, tz, cal.rules, own, cal);
    if (c.days.length === 0) return toast(BOOKING_COPY.nothingToBook);
    const day =
      preset?.day ??
      (await select(
        at,
        BOOKING_COPY.day,
        c.days.map((d) => ({ title: formatDay(labInstant(d, 12 * 60, tz), tz), value: d, description: BOOKING_COPY.dayLeft(c.left(d)) })),
      ));
    if (day === undefined) return;
    const starts = c.starts(day);
    if (starts.length === 0) return toast(BOOKING_COPY.nothingOnDay);
    const start = await select(
      at,
      BOOKING_COPY.start,
      starts.map((t) => ({ title: formatLocalTime(t, tz), value: t })),
      preset && starts.find((t) => t >= preset.from),
    );
    if (start === undefined) return;
    const end = await select(
      at,
      BOOKING_COPY.end,
      c.ends(start).map((e) => ({ title: formatLabTime(e, tz, start), value: e, description: formatHours(e - start) })),
    );
    if (end === undefined) return;
    // The project is optional, and a list that cannot be read only skips the question.
    const projects = list.ok ? (list.output as ProjectListResponse).projects : [];
    let project: { id: number; name: string } | null = null;
    if (projects.length > 0) {
      const picked = await select<{ id: number; name: string } | null>(at, BOOKING_COPY.project, [
        { title: BOOKING_COPY.noProject, value: null },
        ...projects.map((p) => ({ title: p.name, value: p })),
      ]);
      if (picked === undefined) return;
      project = picked;
    }
    const pressed = await answered(at, ask(ctx, choice, scope, bookConfirm(start, end, tz, project?.name ?? null, c.left), 0));
    if (pressed !== 0) return;
    const done = await irl.call("book", { user_id: at, start_at: iso(start), end_at: iso(end), ...(project ? { project_id: project.id } : {}) });
    // A refusal is read again too: it usually means the calendar changed.
    changed();
    if (!done.ok) return toast(done.message, "error");
    toast(BOOKING_COPY.booked(start, end, tz), "success");
  }

  const book = (preset?: { day: string; from: number }) => once(() => choose(screen.load(), preset));

  /** Asks first, with "Keep it" selected (PA-108). */
  async function cancel(b: BookingInfo, tz: string): Promise<void> {
    if (b.state === "unknown") return toast(BOOKING_COPY.stateUnknown, "error");
    const at = scope.account();
    const pressed = await answered(at, ask(ctx, choice, scope, cancelText(b, tz), 1));
    if (pressed !== 0 || at === null) return;
    const r = await irl.call("cancel_booking", { user_id: at, id: b.id });
    changed();
    if (!r.ok) return toast(r.message, "error");
    toast(BOOKING_COPY.cancelled, "success");
  }

  /** S-06 and PA-98: end times in steps, up to the next booking, maintenance, the horizon or the day's cap. */
  async function extend(): Promise<void> {
    const r = await read(screen.load());
    if (r === null) return;
    const { at, cal, own } = r;
    const b = runningBooking(own, r.now);
    if (b === null) return toast(BOOKING_COPY.noRunning);
    if (b.state === "unknown") return toast(BOOKING_COPY.stateUnknown, "error");
    const currentEnd = Date.parse(b.end_at);
    const ends = bookingChoices(r.now, cal.time_zone, cal.rules, own, cal).ends(currentEnd);
    if (ends.length === 0) return toast(BOOKING_COPY.cannotExtend);
    const end = await select(at, BOOKING_COPY.extend, extendOptions(ends, cal.time_zone, currentEnd));
    if (end === undefined) return;
    const done = await irl.call("extend", { user_id: at, id: b.id, end_at: iso(end) });
    changed();
    if (!done.ok) return toast(done.message, "error");
    toast(BOOKING_COPY.extended(Date.parse((done.output as BookingResponse).booking.end_at), cal.time_zone, r.now), "success");
  }

  const screen = readScreen<Data>(ctx, scope, {
    name: "book",
    async load() {
      const from = now();
      const [cal, own] = await Promise.all([
        readOp(irl, "calendar", { from: iso(from), to: iso(from + CALENDAR_SPAN_DAYS * 24 * 3_600_000) }),
        readOp(irl, "own_bookings", {}),
      ]);
      if (!cal.ok) return cal;
      if (!own.ok) return own;
      return { ok: true, value: { now: from, cal: cal.value, own: own.value, list: upcoming(own.value, from) } };
    },
    view: (d, selected) => bookScreen(d.list, d.cal.time_zone, selected),
    rows: (d) => d.list.length,
    keys: ({ shown, selected }) => [
      { id: "irl.book.new", title: "Book the machine", bind: "b", run: () => void book() },
      {
        id: "irl.book.cancel",
        title: "Cancel the booking",
        bind: "c",
        run: () => {
          const d = shown()?.value;
          const b = d?.list[selected()];
          if (d === undefined || b === undefined) return false;
          void cancel(b, d.cal.time_zone);
        },
      },
    ],
  });
  return {
    /** `/book` opens the list and asks at once for a new booking, from the same read. */
    open() {
      const reading = screen.open();
      void once(() => choose(reading));
    },
    book,
    cancel,
    extend: () => once(extend),
    /** Reads the list again, if it is on screen. */
    refresh: screen.refresh,
    /** A change of account drops what was read and reads again. It does not wait for what the account before was doing. */
    account() {
      running = null;
      screen.account();
    },
    unregister: screen.unregister,
  };
}
