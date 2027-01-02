import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import { REPORT_COPY, REPORT_LIMIT, type ReportDraft, reportPreview } from "../view/reports";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { createScreenText, registerScreen } from "./screen";
import { createTextEditor } from "./text-editor";

/**
 * `/report` (D-66): a text area, then everything that is sent, and `s` sends it. It also opens while the service cannot
 * be reached or nobody is signed in, and then says whom to ask. The text stays until it is sent or discarded, also when
 * the person leaves the screen. Call it from the top level of setup.
 */
export function createReportScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope) {
  const [draft, setDraft] = createSignal<ReportDraft | null>(null);
  const [contact, setContact] = createSignal<string | null>(null);
  /** The account whose text it is, null while none is known. */
  let writer: number | null = null;
  const text = createScreenText("report");
  const editor = createTextEditor(ctx, choice, (spec) => void ask(ctx, choice, scope, REPORT_COPY.discard, 1).then((button) => button !== undefined && spec.choose(button)));

  function write(typed: string): void {
    editor.open(
      {
        title: REPORT_COPY.title,
        // Whom to ask is known a moment after the screen opens.
        get note() {
          return REPORT_COPY.note(contact());
        },
        keys: REPORT_COPY.keys,
        // Any text counts as a change, so Escape asks before it is lost.
        body: "",
        async onSave(body) {
          const written = body.trim();
          if (written === "") return REPORT_COPY.empty;
          if (written.length > REPORT_LIMIT) return REPORT_COPY.tooLong(written.length);
          const by = writer;
          const r = await irl.call("report_details", {});
          // Another account signed in meanwhile, and its screen starts empty.
          if (by !== null && by !== writer) return null;
          if (!r.ok) return r.message;
          setDraft({ text: written, ...r.output, failure: null, sending: false });
          return null;
        },
        onClose: () => (setDraft(null), screen.close()),
      },
      typed,
    );
  }

  async function send(d: ReportDraft): Promise<void> {
    const mine = { ...d, sending: true };
    setDraft(mine);
    const at = scope.account();
    const r = await irl.call("send_report", { ...(at === null ? {} : { user_id: at }), text: d.text, details: d.details });
    // Another account signed in meanwhile, and its screen starts empty.
    if (draft() !== mine) return;
    if (!r.ok) return void setDraft({ ...d, failure: r.message });
    setDraft(null);
    ctx.ui.toast.show({ message: REPORT_COPY.sent, variant: "success" });
    screen.close();
  }

  const render = editor.over(() => text.render({ lines: () => (draft() === null ? [] : reportPreview(draft()!)) }));
  const keys = editor.keys("report", [
    { id: "irl.report.down", bind: "down", run: () => text.scrollBy(1) },
    { id: "irl.report.up", bind: "up", run: () => text.scrollBy(-1) },
    ...text.pageKeys,
    {
      id: "irl.report.send",
      title: "Send the report",
      bind: "s",
      run: () => {
        const d = draft();
        if (d === null || d.sending) return false;
        void send(d);
      },
    },
  ]);
  const screen = registerScreen(ctx, "report", render, keys, () => {
    if (editor.editing() !== null) return editor.escape();
    const d = draft();
    if (d === null) return false;
    // A report on its way is not changed any more.
    if (!d.sending) (setDraft(null), write(d.text));
    return true;
  });
  return {
    open() {
      void irl.call("report_details", {}).then((r) => r.ok && setContact(r.output.contact));
      if (editor.editing() === null && draft() === null) (writer = scope.account()), write("");
      screen.open();
    },
    /** A text stays over a sign-out, and another person does not see it. */
    account() {
      const now = scope.account();
      if (now === null || now === writer) return;
      const other = writer !== null;
      writer = now;
      if (!other || (editor.editing() === null && draft() === null)) return;
      editor.drop();
      setDraft(null);
      screen.close();
    },
    unregister: screen.unregister,
  };
}
