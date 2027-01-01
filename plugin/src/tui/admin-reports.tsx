import type { AdminReport, AdminReportsResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { ClientState } from "../core/store";
import { REPORTS_COPY, reportLines, reportsView } from "../view/reports";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListAction, type ListCtx, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";

/**
 * The Problem reports screen of `/admin` (D-66): Enter reads the selected report whole on a screen of its own, and on
 * both `d` marks it done or open again and `x` deletes it. Call it from the top level of setup.
 */
export function createAdminReportsScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const tz = () => state()?.status?.time_zone ?? null;
  const { busy, once, change, confirmed, reset } = createListActions(ctx, irl, choice, scope);

  /** The two actions, for a screen whose report is `of`. */
  const actions = <T, K extends number>(of: (c: ListCtx<T, K>) => AdminReport | undefined, row?: true): ListAction<T, K>[] => {
    const on = (run: (c: ListCtx<T, K>, r: AdminReport) => Promise<unknown>) => (c: ListCtx<T, K>) => {
      const r = of(c);
      return r === undefined || busy() ? false : once(async () => (await run(c, r), row ? undefined : list.reload()));
    };
    return [
      { id: "done", key: "d", label: "done or open again", row, run: on((c, r) => change(c, "admin_set_report", { user_id: c.at, id: r.id, done: r.done_at === null })) },
      {
        id: "delete",
        key: "x",
        label: "delete",
        row,
        run: on(async (c, r) => (await confirmed(c, REPORTS_COPY.deleteTitle, REPORTS_COPY.deleteQuestion(r.display_name), REPORTS_COPY.deleteButtons, 1)) && change(c, "admin_delete_report", { user_id: c.at, id: r.id })),
      },
    ];
  };

  let opened: number | null = null;
  const one = adminListScreen<AdminReport, number>(ctx, scope, {
    name: "admin_report",
    title: "Problem report",
    async load() {
      const r = await read(irl, "admin_reports", {});
      if (!r.ok) return r;
      const report = r.value.reports.find((x) => x.id === opened);
      return report === undefined ? { ok: false, message: REPORTS_COPY.gone } : { ok: true, value: report };
    },
    view: (r) => ({ header: reportLines(r, tz()), rows: [] }),
    actions: actions((c) => c.data),
  });

  const list = adminListScreen<AdminReportsResponse, number>(ctx, scope, {
    name: "admin_reports",
    title: "Problem reports",
    load: () => read(irl, "admin_reports", {}),
    view: (data) => reportsView(data, tz()),
    enter: {
      label: "read",
      run: (c) => {
        if (c.selected === null || busy()) return false;
        opened = c.selected;
        one.open();
      },
    },
    actions: actions((c) => c.data.reports.find((r) => r.id === c.selected), true),
  });
  return {
    open: list.open,
    account: () => (reset(), (opened = null), one.account(), list.account()),
    unregister: () => (one.unregister(), list.unregister()),
  };
}
