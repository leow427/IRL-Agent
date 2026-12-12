import type { InputRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { createEffect, Show } from "solid-js";
import { SIGN_IN } from "../view/greeting";
import type { SignInForm } from "./sign-in-form";

/** One line of the dialog with its input under it. */
function Field(props: { form: SignInForm; index: 0 | 1; label: string; ref: (r: InputRenderable) => void }) {
  return (
    <>
      <text>{props.label}</text>
      <box flexDirection="row">
        <text>{"> "}</text>
        <input flexGrow={1} ref={props.ref} onInput={(v) => props.form.input(props.index, v)} onSubmit={() => void props.form.enter(props.index)} />
      </box>
    </>
  );
}

function SignInView(props: { form: SignInForm }) {
  const inputs: InputRenderable[] = [];
  // The host focuses its own field as a dialog opens, so the input takes focus a moment later, as OpenCode's do.
  createEffect(() => {
    const i = props.form.field();
    setTimeout(() => {
      const input = inputs[i];
      if (input && !input.isDestroyed) input.focus();
    }, 1);
  });
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <Field form={props.form} index={0} label={SIGN_IN.studentId} ref={(r) => (inputs[0] = r)} />
      <Field form={props.form} index={1} label={SIGN_IN.code} ref={(r) => (inputs[1] = r)} />
      <Show when={props.form.error()}>
        <text> </text>
        <text>{props.form.error()}</text>
      </Show>
    </box>
  );
}

/** D-51 and PA-89: one dialog with the student ID and the optional code, with the keys of `signInKeyLayer`. */
export function showSignIn(ctx: Plugin.Context, form: SignInForm): void {
  if (form.isOpen()) return;
  form.open();
  ctx.ui.dialog.show(() => <SignInView form={form} />, form.closed);
  ctx.ui.dialog.set({ size: "medium" });
}
