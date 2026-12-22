import type { HardwareWindow } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { AdminHardwareResponse } from "../core/replies";
import { HARDWARE_WINDOWS, hardwareView } from "../view/hardware";
import { adminListScreen, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";

const FIRST: HardwareWindow = "24h";
/** PA-454, as often as the service reads the engine. */
const REFRESH_MS = 15_000;

/**
 * The Hardware screen of `/admin` (section 10.3): the charts of the last 24 hours, `w` for the next window, and a
 * refresh every 15 seconds while one of the two short windows is on screen: a point of a longer one covers hours, and
 * the service reads months of records for it. As on the Usage screen, the window named is the answer's. Call it from
 * the top level of setup.
 */
export function createAdminHardwareScreen(ctx: Plugin.Context, irl: IrlClient, scope: Scope) {
  /** The window asked for. */
  let window = FIRST;
  const list = adminListScreen<AdminHardwareResponse, number>(ctx, scope, {
    name: "admin_hardware",
    title: "Hardware",
    load: () => read(irl, "admin_hardware", { window }),
    view: (h) => ({ header: hardwareView(h), rows: [] }),
    actions: [
      {
        id: "window",
        key: "w",
        label: "next window",
        run: (c) => {
          window = HARDWARE_WINDOWS[(HARDWARE_WINDOWS.indexOf(window) + 1) % HARDWARE_WINDOWS.length]!;
          void c.reload({ top: true });
        },
      },
    ],
  });
  const timer = setInterval(() => void ((window === "1h" || window === "24h") && list.refresh()), REFRESH_MS);
  const reset = () => void (window = FIRST);
  return {
    open: () => (reset(), list.open()),
    account: () => (reset(), list.account()),
    unregister: () => (clearInterval(timer), list.unregister()),
  };
}
