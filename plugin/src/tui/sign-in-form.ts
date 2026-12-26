import type { Plugin } from "@opencode/plugin/tui";
import type { CallResult, RpcOps } from "../rpc-ops";
import { SIGN_IN_UNDER_WAY } from "../view/greeting";
import type { SignalFactory } from "./signal";

type SignIn = RpcOps["sign_in"];

/**
 * The sign-in dialog's state (D-51, PA-89): the student ID and the optional code, which input has focus, and the
 * service's refusal. The values live only while the dialog is open and go only to the server part.
 */
export function createSignInForm(deps: {
  createSignal: SignalFactory;
  submit(input: SignIn["input"]): Promise<CallResult<SignIn["output"]>>;
  /** `open` is whether the dialog that sent the values is still on screen. */
  done(output: SignIn["output"], open: boolean): void;
}) {
  const { createSignal } = deps;
  const [isOpen, setOpen] = createSignal(false);
  const [field, setField] = createSignal<0 | 1>(0);
  const [error, setError] = createSignal<string | null>(null);
  let values = ["", ""];
  /** How often the dialog was opened. */
  let opened = 0;
  /** The opening whose values have not been answered. Only one is sent at a time: two could add two devices. */
  let busy: number | null = null;

  const close = () => {
    setOpen(false);
    values = ["", ""];
  };
  async function submit(): Promise<void> {
    const [id, code] = values.map((v) => v!.trim());
    if (!isOpen() || !id || busy === opened) return;
    if (busy !== null) return void setError(SIGN_IN_UNDER_WAY);
    const mine = (busy = opened);
    setError(null);
    const result = await deps.submit({ student_id: id, ...(code ? { code } : {}) }).finally(() => void (busy = null));
    const open = isOpen() && opened === mine;
    // Also in a dialog opened again since, whose Enter waited for this answer.
    if (!result.ok) return void (isOpen() && setError(result.message));
    if (open) close();
    deps.done(result.output, open);
  }

  return {
    isOpen,
    field,
    error,
    open() {
      close();
      opened++;
      setField(0);
      setError(null);
      setOpen(true);
    },
    /** The dialog closed, by Escape or by the host. */
    closed: close,
    input(i: 0 | 1, value: string) {
      values[i] = value;
    },
    move() {
      setField(field() === 0 ? 1 : 0);
    },
    /**
     * Enter in input `i` (PA-112): in the student ID line it moves to the code line, once an ID is typed, and in the
     * code line it submits. The key layer and the input itself may both see one Enter, which then still acts once.
     */
    enter(i: 0 | 1): Promise<void> {
      if (i === 1) return submit();
      if (values[0]!.trim()) setField(1);
      return Promise.resolve();
    },
    submit,
  };
}

export type SignInForm = ReturnType<typeof createSignInForm>;

/** The sign-in dialog's keys, in the `modal` mode a dialog puts the keymap in: Tab moves, Enter as `enter` says. */
export function signInKeyLayer(f: SignInForm): Plugin.KeymapLayer {
  return {
    mode: "modal",
    enabled: f.isOpen,
    priority: 100,
    commands: [
      { id: "irl.sign_in.next", bind: "tab", run: f.move },
      { id: "irl.sign_in.previous", bind: "shift+tab", run: f.move },
      { id: "irl.sign_in.submit", bind: "return", run: () => f.enter(f.field()) },
    ],
  };
}
