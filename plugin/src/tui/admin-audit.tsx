import type { AuditVerifyResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import type { AdminUser } from "../core/replies";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { accountNames } from "../view/admin";
import { AUDIT_GROUPS, auditView, chainLine } from "../view/audit";
import { choiceTextWidth } from "../view/booking";
import { adminListScreen, type ListCtx, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { modal } from "./read-screen";

/** The page asked for: its filters, and the `before_id` of every page after the newest up to it. */
type Query = { group: string | null; person: number | null; pages: number[] };
type Data = RpcOps["admin_audit"]["output"] & { query: Query; users: AdminUser[] };

const PAGE_ENTRIES = 50;
const NEWEST: Query = { group: null, person: null, pages: [] };

/**
 * The Audit log screen of `/admin` (section 10.2): the newest entries first, `]` and `[` for older and newer ones, `f`
 * and `u` to filter by kind and by person, and `c` to clear both. The whole log is checked when the screen opens and on
 * `r`, not for another page. Call it from the top level of setup.
 */
export function createAdminAuditScreen(ctx: Plugin.Context, irl: IrlClient, scope: Scope, state: () => ClientState | null) {
  let query = NEWEST;
  /** What the newest check that answered found. It lives outside the page, which can fail to load or be overtaken. */
  const [chain, setChain] = createSignal<AuditVerifyResponse | null>(null);
  /** The numbers of the newest check asked for and of the newest that answered, and whether the next read keeps it. */
  let newest = 0;
  let answered = 0;
  let keep = false;

  function show(c: ListCtx<Data, number>, next: Query): void {
    query = next;
    keep = true;
    void c.reload({ top: true });
  }

  async function pick<V>(c: ListCtx<Data, number>, title: string, options: Array<{ title: string; value: V | null }>, current: V | null, filter: (v: V | null) => Partial<Query>) {
    const picked = await scope.dialog(() => ctx.ui.dialog.select<V | null>({ title, options, current }));
    if (picked !== undefined && scope.account() === c.at) show(c, { ...query, ...filter(picked), pages: [] });
  }

  const list = adminListScreen<Data, number>(ctx, scope, {
    name: "admin_audit",
    title: "Audit log",
    async load() {
      const q = query;
      // A page asked for while a check is unanswered checks again.
      const known = keep && answered === newest ? chain() : null;
      keep = false;
      const mine = known === null ? ++newest : 0;
      const [page, users, checked] = await Promise.all([
        read(irl, "admin_audit", {
          order: "desc",
          limit: PAGE_ENTRIES,
          ...(q.group !== null && { action: q.group }),
          ...(q.person !== null && { id: q.person }),
          ...(q.pages.length > 0 && { before_id: q.pages.at(-1)! }),
        }),
        read(irl, "admin_users", {}),
        known === null ? read(irl, "admin_verify_audit", {}) : ({ ok: true, value: known } as const),
      ]);
      if (!checked.ok) return page.ok ? checked : page;
      if (mine > answered) {
        answered = mine;
        setChain(checked.value);
      }
      // A log found broken is said even when its entries cannot be read.
      const failed = (message: string) => ({ ok: false, message: known === null ? `${message} ${chainLine(checked.value)}` : message }) as const;
      if (!page.ok) return failed(page.message);
      if (!users.ok) return failed(users.message);
      return { ok: true, value: { ...page.value, query: q, users: users.value.users } };
    },
    view: (data) => {
      const { group, person } = data.query;
      const names = accountNames(data.users.map((u) => [u.id, u.display_name]));
      return auditView({
        entries: data.entries,
        names,
        labels: new Map(Object.entries(data.labels)),
        tz: state()?.status?.time_zone ?? null,
        chain: chain(),
        group: AUDIT_GROUPS.find((g) => g.prefix === group)?.label ?? null,
        person: person === null ? null : (names.get(person) ?? `account ${person}`),
        more: data.next_before_id !== null,
      });
    },
    actions: [
      {
        id: "newer",
        key: "[",
        label: "newer entries",
        run: (c) => {
          // A page asked for and not shown yet: r asks for it again.
          if (c.data.query !== query || query.pages.length === 0) return false;
          show(c, { ...query, pages: query.pages.slice(0, -1) });
        },
      },
      {
        id: "older",
        key: "]",
        label: "older entries",
        run: (c) => {
          if (c.data.query !== query || c.data.next_before_id === null) return false;
          show(c, { ...query, pages: [...query.pages, c.data.next_before_id] });
        },
      },
      {
        id: "filter",
        key: "f",
        label: "filter by kind",
        run: (c) => {
          if (modal(ctx)) return false;
          const options = [{ title: "Everything", value: null }, ...AUDIT_GROUPS.map((g) => ({ title: g.label, value: g.prefix }))];
          void pick(c, "Show which entries?", options, query.group, (group) => ({ group }));
        },
      },
      {
        id: "person",
        key: "u",
        label: "filter by person",
        run: (c) => {
          if (modal(ctx)) return false;
          const people = [...accountNames(c.data.users.map((u) => [u.id, u.display_name]), choiceTextWidth())].sort((a, b) => a[1].localeCompare(b[1]));
          const options = [{ title: "Everyone", value: null }, ...people.map(([value, title]) => ({ title, value }))];
          void pick(c, "Show entries about whom?", options, query.person, (person) => ({ person }));
        },
      },
      {
        id: "clear",
        key: "c",
        label: "clear the filters",
        run: (c) => {
          if (query.group === null && query.person === null) return false;
          show(c, NEWEST);
        },
      },
    ],
  });
  // The list draws nothing until its next read, which checks the log again, so an earlier result is never shown.
  const reset = () => void (query = NEWEST);
  return {
    open: () => (reset(), list.open()),
    account: () => (reset(), list.account()),
    unregister: list.unregister,
  };
}
