import type { AdminDevice } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { accountNames } from "../view/admin";
import { devicesAdminView, removeDeviceConfirm } from "../view/admin-devices";
import { CHOICE_TEXT_WIDTH } from "../view/booking";
import { DEVICES_COPY } from "../view/devices";
import { wrapText } from "../view/width";
import { adminListScreen, type ListCtx, read } from "./admin-list";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./read-screen";

type Data = RpcOps["admin_devices"]["output"];

/**
 * The Devices screen of `/admin` (section 10.2): every device, `f` to show one person's, and `x` to remove the selected
 * one after asking, with "Keep it" selected first. Call it from the top level of setup.
 */
export function createAdminDevicesScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  /** The person whose devices are shown, or null for everyone's. */
  const [person, setPerson] = createSignal<number | null>(null);

  async function filter(c: ListCtx<Data, number>): Promise<void> {
    const named = new Map(c.data.devices.map((d) => [d.user_id, d.user_display_name]));
    const people = [...accountNames(named, CHOICE_TEXT_WIDTH)].sort((a, b) => a[1].localeCompare(b[1]));
    const options = [{ title: "Everyone", value: null }, ...people.map(([value, title]) => ({ title, value }))];
    const picked = await scope.dialog(() => ctx.ui.dialog.select<number | null>({ title: "Show whose devices?", options, current: person() }));
    if (picked !== undefined && scope.account() === c.at) setPerson(picked);
  }

  async function remove(c: ListCtx<Data, number>, d: AdminDevice): Promise<void> {
    const current = c.data.current_device_id;
    // An admin's own device may be this one when the service does not name it.
    const isCurrent = current === null && d.user_id === c.at ? null : d.id === current;
    const lines = wrapText(removeDeviceConfirm(d, isCurrent), CHOICE_TEXT_WIDTH);
    const pressed = await ask(ctx, choice, scope, { title: DEVICES_COPY.removeTitle, lines, buttons: [...DEVICES_COPY.removeButtons] }, 1);
    if (pressed !== 0 || scope.account() !== c.at) return;
    const r = await irl.call("admin_remove_device", { user_id: c.at, id: d.id });
    if (!r.ok) c.say(r.message);
    await c.reload();
  }

  const list = adminListScreen<Data, number>(ctx, scope, {
    name: "admin_devices",
    title: "Devices",
    load: () => read(irl, "admin_devices", {}),
    view: (data) => {
      const status = state()?.status;
      // The service's clock, since the laptop's may differ.
      const now = status ? Date.parse(status.now) : Date.now();
      return devicesAdminView(data.devices, { currentDeviceId: data.current_device_id, filterUserId: person(), now, tz: status?.time_zone ?? null });
    },
    actions: [
      {
        id: "filter",
        key: "f",
        label: "filter by person",
        run: (c) => {
          if (modal(ctx)) return false;
          void filter(c);
        },
      },
      {
        id: "remove",
        key: "x",
        label: "remove the device",
        row: true,
        run: (c) => {
          const d = c.data.devices.find((x) => x.id === c.selected);
          if (d === undefined) return false;
          void remove(c, d);
        },
      },
    ],
  });
  return {
    open: () => (setPerson(null), list.open()),
    account: () => (setPerson(null), list.account()),
    unregister: list.unregister,
  };
}
