import type { MaintenanceBlock, MaintenanceResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { AdminBooking, AdminCurrentTurnResponse } from "../core/replies";
import type { ClientState } from "../core/store";
import { accountNames } from "../view/admin";
import {
  ADMIN_BOOKINGS_COPY as COPY,
  adminBookingsView,
  blockChoices,
  blockConfirm,
  blockCreatedToast,
  BOOKING_NAME_WIDTH,
  type BookingKey,
  bookingWindow,
  cancelConfirm,
  endTurnConfirm,
  isLive,
  maintenanceConfirm,
  overlapping,
  removeBlockConfirm,
  turnTitle,
} from "../view/admin-bookings";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListAction, type ListCtx, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./screen";

type Turn = NonNullable<AdminCurrentTurnResponse["turn"]>;
type Data = { week: number; from: number; to: number; tz: string; now: number; turns: Turn[]; bookings: AdminBooking[]; maintenance: MaintenanceResponse; names: Map<number, string> };
type Ctx = ListCtx<Data, BookingKey>;

const iso = (ms: number) => new Date(ms).toISOString();
/** Why there is nothing to cancel. */
const notLive = (b: AdminBooking | undefined) => (b?.state === "unknown" ? COPY.stateUnknown : COPY.over);
/** The people's names as `accountNames` tells them apart. */
const namedBookings = (list: AdminBooking[], names: Map<number, string>) => list.map((b) => ({ ...b, owner: { display_name: names.get(b.owner_user_id) ?? b.owner.display_name } }));
/** Every open turn. A service before the seats sends only `turn`. */
const namedTurns = ({ turn, turns = turn ? [turn] : [] }: AdminCurrentTurnResponse, names: Map<number, string>): Turn[] =>
  turns.map((t) => ({ ...t, holder_display_name: names.get(t.holder_user_id) ?? t.holder_display_name }));

/**
 * The Bookings screen of `/admin` (section 10.2): 9 days of bookings from yesterday and the maintenance blocks, `[` and
 * `]` for another week, `x` to cancel a booking or remove a block, `e` to end an open turn, `m` for maintenance mode
 * and `b` to block out time. The days and the choices follow the time the service gives with each read, since a status
 * is as old as the last change. Call it from the top level of setup.
 */
export function createAdminBookingsScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const { busy, once, change, confirmed, reset } = createListActions(ctx, irl, choice, scope);
  /** The weeks from this one to the days asked for. */
  let week = 0;

  /** The status can be missing, so several open turns say it too. */
  const several = (turns: Turn[]) => (state()?.status?.machine.capacity ?? 1) > 1 || turns.length > 1;

  /** The open turns and the service's time, or null after saying why not or when the account changed. */
  async function currentTurn(c: Ctx): Promise<AdminCurrentTurnResponse | null> {
    const r = await read(irl, "admin_current_turn", {});
    if (scope.account() !== c.at) return null;
    if (!r.ok) return (c.say(r.message), null);
    return r.value;
  }

  /** Asks about the booking as it is now: it may have started, ended or been extended since the list was read. */
  async function cancel(c: Ctx, listed: AdminBooking): Promise<void> {
    const r = await read(irl, "admin_bookings", { from: listed.start_at, to: listed.end_at });
    if (scope.account() !== c.at) return;
    if (!r.ok) return c.say(r.message);
    const b = namedBookings(r.value.bookings, c.data.names).find((x) => x.id === listed.id);
    if (b === undefined || !isLive(b)) {
      c.say(notLive(b));
      return void c.reload();
    }
    if (await confirmed(c, COPY.cancelTitle, cancelConfirm(b, c.data.tz), COPY.cancelButtons)) await change(c, "admin_cancel_booking", { user_id: c.at, id: b.id });
  }

  async function remove(c: Ctx, b: MaintenanceBlock): Promise<void> {
    if (await confirmed(c, COPY.removeTitle, removeBlockConfirm(b, c.data.tz), COPY.removeButtons)) await change(c, "admin_remove_block", { user_id: c.at, id: b.id });
  }

  /** PA-213: the turn just read is the one that ends, so the service refuses when it changed hands meanwhile. */
  async function endTurn(c: Ctx): Promise<void> {
    const r = await currentTurn(c);
    if (r === null) return;
    const turns = namedTurns(r, c.data.names);
    if (turns.length === 0) return ctx.ui.toast.show({ message: COPY.noTurn, variant: "info" });
    const now = Date.parse(r.now);
    const turn = turns.length === 1 ? turns[0]! : await pick(c, COPY.endWhich, turns.map((t) => ({ title: turnTitle(t, r.time_zone, now), value: t })));
    if (turn === undefined) return;
    if (await confirmed(c, COPY.endTitle, endTurnConfirm(turn, r.time_zone, now, several(turns)), COPY.endButtons)) await change(c, "admin_end_turn", { user_id: c.at, turn_id: turn.id });
  }

  async function switchMode(c: Ctx): Promise<void> {
    const on = !c.data.maintenance.mode;
    if (await confirmed(c, COPY.modeTitle, maintenanceConfirm(on, several(c.data.turns)), COPY.modeButtons(on))) await change(c, "admin_set_maintenance_mode", { user_id: c.at, on });
  }

  /** The option picked, or undefined when the select was closed, another dialog is open, the admin left the list or the account changed. */
  async function pick<V>(c: Ctx, title: string, options: Array<{ title: string; value: V }>): Promise<V | undefined> {
    if (modal(ctx) || !c.isOpen()) return undefined;
    const value = await scope.dialog(() => ctx.ui.dialog.select<V>({ title, options }));
    return scope.account() === c.at ? value : undefined;
  }

  async function block(c: Ctx): Promise<void> {
    const r = await currentTurn(c);
    if (r === null) return;
    const now = Date.parse(r.now);
    const choices = blockChoices(now, r.time_zone);
    const times = <V,>(list: Array<{ label: string; at: V }>) => list.map((o) => ({ title: o.label, value: o.at }));
    const day = await pick(c, COPY.day, choices.days.map((d) => ({ title: d.label, value: d.day })));
    if (day === undefined) return;
    const start = await pick(c, COPY.start, times(choices.starts(day)));
    if (start === undefined) return;
    const end = await pick(c, COPY.end, times(choices.ends(start)));
    if (end === undefined) return;
    // Read for the block's own time, which can lie outside the days shown.
    const from = start === "now" ? now - (now % 60_000) : start;
    const list = await read(irl, "admin_bookings", { from: iso(from), to: iso(end) });
    if (scope.account() !== c.at) return;
    if (!list.ok) return c.say(list.message);
    const overlaps = overlapping(namedBookings(list.value.bookings, c.data.names), from, end);
    if (!(await confirmed(c, COPY.blockTitle, blockConfirm(start, end, overlaps, r.time_zone, several(namedTurns(r, c.data.names))), COPY.blockButtons))) return;
    const done = await change(c, "admin_add_block", { user_id: c.at, start_at: start === "now" ? start : iso(start), end_at: iso(end) });
    if (done !== null) ctx.ui.toast.show({ message: blockCreatedToast(done.cancelled_booking_ids.length), variant: "success" });
  }

  const turnWeek = (id: string, key: string, label: string, step: number): ListAction<Data, BookingKey> => ({
    id,
    key,
    label,
    run: (c) => {
      // A week asked for and not shown yet: r asks for it again.
      if (c.data.week !== week) return false;
      week += step;
      void c.reload({ top: true });
    },
  });

  const list = adminListScreen<Data, BookingKey>(ctx, scope, {
    name: "admin_bookings",
    title: "Bookings",
    async load() {
      const asked = week;
      const current = await read(irl, "admin_current_turn", {});
      if (!current.ok) return current;
      const { time_zone: tz } = current.value;
      const now = Date.parse(current.value.now);
      const { from, to } = bookingWindow(now, tz, asked);
      const [bookings, maintenance, users] = await Promise.all([
        read(irl, "admin_bookings", { from: iso(from), to: iso(to) }),
        read(irl, "admin_maintenance", {}),
        read(irl, "admin_users", {}),
      ]);
      if (!bookings.ok) return bookings;
      if (!maintenance.ok) return maintenance;
      if (!users.ok) return users;
      const names = accountNames(users.value.users.map((u) => [u.id, u.display_name]), BOOKING_NAME_WIDTH);
      const value = { week: asked, from, to, tz, now, turns: namedTurns(current.value, names), bookings: namedBookings(bookings.value.bookings, names), maintenance: maintenance.value, names };
      return { ok: true, value };
    },
    view: (data) => {
      const status = state()?.status ?? null;
      // The status is live, and can be newer than what was read or older.
      return adminBookingsView({ ...data, status, mismatch: state()?.service === "mismatch", now: Math.max(data.now, status === null ? 0 : Date.parse(status.now)) });
    },
    actions: [
      turnWeek("earlier", "[", "an earlier week", -1),
      turnWeek("later", "]", "a later week", 1),
      { id: "end_turn", key: "e", label: "end the turn", run: (c) => once(() => endTurn(c)) },
      { id: "mode", key: "m", label: "maintenance mode", run: (c) => once(() => switchMode(c)) },
      { id: "block", key: "b", label: "block out time", run: (c) => once(() => block(c)) },
      {
        id: "cancel",
        key: "x",
        label: "cancel or remove",
        row: true,
        run: (c) => {
          if (c.selected === null || busy()) return false;
          const { kind, id } = c.selected;
          if (kind === "block") {
            const b = c.data.maintenance.blocks.find((x) => x.id === id)!;
            return b.removed_at === null ? once(() => remove(c, b)) : c.say(COPY.removed);
          }
          const b = c.data.bookings.find((x) => x.id === id)!;
          return isLive(b) ? once(() => cancel(c, b)) : c.say(notLive(b));
        },
      },
    ],
  });
  return {
    open: () => ((week = 0), list.open()),
    account: () => (reset(), (week = 0), list.account()),
    unregister: list.unregister,
  };
}
