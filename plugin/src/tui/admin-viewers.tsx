import type { AdminViewer, AdminViewersResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { QUESTION_NAME_WIDTH } from "../view/people";
import { linkShown, newLinkConfirm, removeViewerConfirm, VIEWERS_COPY, viewerNames, viewersView } from "../view/viewers";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListAction, type ListCtx, read } from "./admin-list";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./read-screen";

type Ctx = ListCtx<AdminViewersResponse, number>;
/** A browser that signs in or a link that is used shows without `r` (Phase 5 run, O-4). */
const REFRESH_MS = 10_000;

/** A viewer's name in questions, told apart from another's of the same name. */
const nameOf = (viewers: AdminViewer[], id: number) => viewerNames(viewers, QUESTION_NAME_WIDTH).get(id)!;

/**
 * The Viewers screen of `/admin` (PA-237): `a` adds a viewer and shows their link, and for the selected one `c` makes a
 * new link and `x` removes them. A link goes from the service to its dialog, and is kept nowhere. Call it from the top
 * level of setup.
 */
export function createAdminViewersScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const tz = () => state()?.status?.time_zone ?? null;
  const { busy, once, change, confirmed, name, reset } = createListActions(ctx, irl, choice, scope);

  async function show(c: Ctx, name: string, r: RpcOps["admin_issue_viewer_link"]["output"]): Promise<void> {
    if (modal(ctx)) return c.say(VIEWERS_COPY.linkHidden);
    const { before, link, after } = linkShown(name, r.link, Date.parse(r.expires_at), tz());
    await ask(ctx, choice, scope, { title: VIEWERS_COPY.linkTitle, lines: [...before, "", link, "", ...after], buttons: VIEWERS_COPY.linkButtons }, 0, "large");
  }

  async function add(c: Ctx): Promise<void> {
    const typed = await name(c, VIEWERS_COPY.addName);
    if (typed === undefined) return;
    const r = await change(c, "admin_create_viewer", { user_id: c.at, name: typed });
    if (r !== null) await show(c, nameOf([...c.data.viewers, r.viewer], r.viewer.id), r);
  }

  /** Asks about the viewer as they are now: a link used since the list was read may have been used by someone else. */
  async function newLink(c: Ctx, listed: AdminViewer): Promise<void> {
    const now = await read(irl, "admin_viewers", {});
    if (scope.account() !== c.at) return;
    if (!now.ok) return c.say(now.message);
    const v = now.value.viewers.find((x) => x.id === listed.id);
    const viewerName = nameOf(v === undefined ? c.data.viewers : now.value.viewers, listed.id);
    // The service refuses a viewer who is gone, in its own words.
    const question = v === undefined ? null : newLinkConfirm(viewerName, { unusedLink: v.link_expires_at !== null, browsers: v.browsers });
    if (question !== null && !(await confirmed(c, VIEWERS_COPY.newLinkTitle, question, VIEWERS_COPY.newLinkButtons))) return;
    const r = await change(c, "admin_issue_viewer_link", { user_id: c.at, id: listed.id });
    if (r !== null) await show(c, viewerName, r);
  }

  async function remove(c: Ctx, v: AdminViewer): Promise<void> {
    const question = removeViewerConfirm(nameOf(c.data.viewers, v.id));
    if (await confirmed(c, VIEWERS_COPY.removeTitle, question, VIEWERS_COPY.removeButtons(v.name), 1)) await change(c, "admin_remove_viewer", { user_id: c.at, id: v.id });
  }

  const onViewer = (id: string, key: string, label: string, run: (c: Ctx, v: AdminViewer) => Promise<void>): ListAction<AdminViewersResponse, number> => ({
    id,
    key,
    label,
    row: true,
    run: (c) => {
      const v = c.data.viewers.find((x) => x.id === c.selected);
      return v === undefined || busy() ? false : once(() => run(c, v));
    },
  });

  const list = adminListScreen<AdminViewersResponse, number>(ctx, scope, {
    name: "admin_viewers",
    title: "Viewers",
    load: () => read(irl, "admin_viewers", {}),
    view: (data, selected) => {
      const v = viewersView(data, { tz: tz() });
      return { ...v, detail: selected === null ? [] : v.detail(selected) };
    },
    actions: [
      { id: "add", key: "a", label: "add", run: (c) => once(() => add(c)) },
      onViewer("new_link", "c", "new link", newLink),
      onViewer("remove", "x", "remove", remove),
    ],
  });
  // Not while an action runs or a dialog is open: the action reads the list again itself.
  const timer = setInterval(() => busy() || list.refresh(), REFRESH_MS);
  return { open: list.open, account: () => (reset(), list.account()), unregister: () => (clearInterval(timer), list.unregister()) };
}
