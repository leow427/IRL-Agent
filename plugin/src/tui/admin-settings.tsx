import type { SettingInfo } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { RpcOps } from "../rpc-ops";
import { allowedRange, confirmFor, isEditable, parseSettingInput, refusalText, settingInput, SETTINGS_COPY as COPY, settingsView } from "../view/settings";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListCtx, read } from "./admin-list";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./screen";
import { createTextEditor, type TextEdit } from "./text-editor";

type Data = RpcOps["admin_settings"]["output"];
type Ctx = ListCtx<Data, string>;

/**
 * The Settings screen of `/admin` (section 10.2): Enter edits the selected setting, in a prompt or, for a text, in the
 * text area, and `d` restores its default. The service checks every value, and one that it refuses is asked for again
 * from what was typed. Call it from the top level of setup.
 */
export function createAdminSettingsScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope) {
  const { busy, once, confirmed, reset } = createListActions(ctx, irl, choice, scope);
  const editor = createTextEditor(ctx, choice, (spec) => void ask(ctx, choice, scope, spec.text, spec.initial ?? 0).then((button) => button !== undefined && spec.choose(button)));
  /** Whether a dialog may open: none is on screen, and the admin has not left for another screen. */
  const canAsk = () => !modal(ctx) && list.isOpen();

  /**
   * Changes a setting, after a question where one is needed. Returns why it was not changed, or null when it was, when
   * it holds that value already, when the admin chose to keep it or when the account changed. `base` is the text that an
   * edit started from: one that another admin changed since is refused once, and the next save replaces it knowingly.
   * `kept` is false once that edit was discarded: then nothing more is sent, and what was sent already is reported.
   */
  async function save(c: Ctx, key: string, value: unknown, base?: { text: unknown }, kept = () => true): Promise<string | null> {
    // The question is about the value as it is now: another admin may have changed it since the list was read.
    const now = await irl.call("admin_settings", {});
    if (scope.account() !== c.at || !kept()) return null;
    if (!now.ok) return now.message;
    const { catalog, client_version } = now.output;
    const s = catalog.find((x) => x.key === key)!;
    if (!Bun.deepEquals(s.value, value)) {
      if (base !== undefined && base.text !== s.value) return (base.text = s.value), COPY.changed;
      const question = confirmFor(s, value, client_version);
      if (question !== null) {
        if (!canAsk()) return COPY.interrupted;
        if (!(await confirmed(c, COPY.confirmTitle, question, COPY.confirmButtons))) return null;
      }
      const r = await irl.call("admin_set_setting", { user_id: c.at, key, value });
      if (scope.account() !== c.at) return null;
      if (!r.ok) {
        void c.reload();
        const why = refusalText(s, r);
        return kept() ? why : (c.say(COPY.refusedAnyway(why)), null);
      }
      if (base !== undefined) base.text = value;
      if (!kept()) ctx.ui.toast.show({ message: COPY.savedAnyway, variant: "info" });
    }
    void c.reload();
    return null;
  }

  const parseAndSave = async (c: Ctx, s: SettingInfo, text: string, base?: { text: unknown }, kept?: () => boolean): Promise<string | null> => {
    const parsed = parseSettingInput(s, text);
    return parsed.ok ? save(c, s.key, parsed.value, base, kept) : parsed.message;
  };

  /** Asks for the value until it is taken or the prompt is closed. A refusal is also the next prompt's description. */
  async function edit(c: Ctx, s: SettingInfo): Promise<void> {
    let value = settingInput(s);
    let refused: string | null = null;
    while (canAsk()) {
      const typed = await scope.dialog(() => ctx.ui.dialog.prompt({ title: s.label, description: refused ?? allowedRange(s) ?? "", value }));
      if (typed === undefined || scope.account() !== c.at) return;
      // Left as it was, it is no change, also when another admin has set another value since.
      if (refused === null && typed === value) return void c.reload();
      refused = await parseAndSave(c, s, typed);
      if (refused === null) return;
      c.say(refused);
      value = typed;
    }
  }

  function editText(c: Ctx, s: SettingInfo): void {
    const base = { text: s.value };
    const edit: TextEdit = {
      title: s.label,
      note: allowedRange(s) ?? undefined,
      body: settingInput(s),
      onSave: async (text) => (text === base.text ? (void c.reload(), null) : parseAndSave(c, s, text, base, () => editor.editing() === edit)),
      onClose: () => void c.reload(),
    };
    editor.open(edit);
  }

  async function restore(c: Ctx, s: SettingInfo): Promise<void> {
    const refusal = await save(c, s.key, s.default);
    if (refusal !== null) c.say(refusal);
  }

  const selected = (c: Ctx) => c.data.catalog.find((s) => s.key === c.selected);
  const list = adminListScreen<Data, string>(ctx, scope, {
    name: "admin_settings",
    title: "Settings",
    load: () => read(irl, "admin_settings", {}),
    view: (data, key) => settingsView(data.catalog, key),
    editor,
    enter: {
      label: "edit",
      run: (c) => {
        const s = selected(c);
        if (s === undefined || busy()) return false;
        if (!isEditable(s)) return c.say(COPY.notEditable);
        return s.unit === "text" ? editText(c, s) : once(() => edit(c, s));
      },
    },
    actions: [
      {
        id: "default",
        key: "d",
        label: "restore the default",
        row: true,
        run: (c) => {
          const s = selected(c);
          if (s === undefined || Bun.deepEquals(s.value, s.default)) return false;
          if (!isEditable(s)) return c.say(COPY.notEditable);
          return once(() => restore(c, s));
        },
      },
    ],
  });
  return {
    open: list.open,
    account: () => (reset(), list.account()),
    unregister: list.unregister,
  };
}
