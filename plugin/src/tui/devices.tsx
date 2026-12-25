import type { Plugin } from "@opencode/plugin/tui";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { choiceTextWidth } from "../view/profile";
import { DEVICES_COPY, devicesView } from "../view/devices";
import { wrapText } from "../view/width";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { createReadScreen } from "./read-screen";
import { modal } from "./screen";

/**
 * `/devices` (sections 5.3 and 5.5): the account's devices. `d` removes the selected one after asking, with "Keep it"
 * selected first, `c` turns the one-time code on or off, and `g` generates a code and shows it once. The service
 * decides each change, and the list is read again after it. Call it from the top level of setup.
 */
export function createDevicesScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null, now: () => number) {
  const tz = () => state()?.status?.time_zone ?? null;
  const error = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  let load: () => Promise<unknown>;

  /** Runs one change for the account shown, then reads the list again, accepted or refused. */
  async function change<K extends "remove_device" | "set_require_code">(op: K, input: RpcOps[K]["input"]): Promise<void> {
    const r = await irl.call(op, input);
    if (!r.ok) error(r.message);
    await load();
  }

  async function remove(at: number, d: RpcOps["devices"]["output"]["devices"][number], requireCode: RpcOps["devices"]["output"]["require_code"]): Promise<void> {
    const text = { title: DEVICES_COPY.removeTitle, lines: wrapText(DEVICES_COPY.remove(d, requireCode), choiceTextWidth()), buttons: [...DEVICES_COPY.removeButtons] };
    if ((await ask(ctx, choice, scope, text, 1)) !== 0 || scope.account() !== at) return;
    await change("remove_device", { user_id: at, id: d.id });
  }

  /** The account whose code is on its way: a second press would make one that no dialog shows. */
  let generating: number | null = null;
  /** The code is shown once, in a dialog, and kept nowhere. */
  async function generate(at: number): Promise<void> {
    if (modal(ctx) || generating === at) return;
    generating = at;
    const r = await irl.call("issue_code", { user_id: at });
    if (generating === at) generating = null;
    if (!r.ok) return error(r.message);
    if (scope.account() !== at || modal(ctx)) return;
    const { code, expires_at } = r.output;
    await scope.dialog(() => ctx.ui.dialog.alert({ title: DEVICES_COPY.codeTitle, message: DEVICES_COPY.code(code, Date.parse(expires_at), tz(), now()) }));
  }

  const screen = createReadScreen(ctx, irl, scope, {
    name: "devices",
    op: "devices",
    view: (list, selected) => devicesView(list, tz(), now(), selected),
    rows: (list) => list.devices.length,
    keys: (s) => {
      load = s.load;
      return [
        {
          id: "irl.devices.remove",
          title: "Remove the device",
          bind: "d",
          run: () => {
            const shown = s.shown();
            const d = shown?.value.devices[s.selected()];
            if (shown == null || d === undefined) return false;
            void remove(shown.at, d, shown.value.require_code);
          },
        },
        {
          id: "irl.devices.code",
          title: "Turn the one-time code on or off",
          bind: "c",
          run: () => {
            const shown = s.shown();
            if (shown === null) return false;
            void change("set_require_code", { user_id: shown.at, enabled: !shown.value.require_code.enabled });
          },
        },
        {
          id: "irl.devices.generate",
          title: "Generate a one-time code",
          bind: "g",
          run: () => {
            const shown = s.shown();
            if (shown === null) return false;
            void generate(shown.at);
          },
        },
      ];
    },
  });
  return screen;
}
