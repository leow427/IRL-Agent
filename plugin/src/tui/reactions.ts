import type { ToastEvent } from "../core/notify";
import type { ClientState } from "../core/store";
import { updateToast } from "../view/greeting";

type Model = { readonly providerID: string; readonly modelID: string } | undefined;

/**
 * What the TUI part opens as the state and the selected model change. Each runs once per change: the update dialog
 * when the client becomes too old, one update toast per start (PA-79), the sign-in dialog when signed out with the IRL
 * model explicitly selected (PA-111), closing it when no longer signed out, and the greeting.
 */
export function createReactions(d: {
  alert(): void;
  toast(t: ToastEvent): void;
  signIn(): void;
  closeSignIn(): void;
  greet(text: string, typing: boolean): void;
}) {
  let tooOld = false;
  let asked = false;
  let toasted = false;
  return (s: ClientState | null, model: Model): void => {
    if (s === null) return;
    const old = s.service === "client_too_old";
    if (old && !tooOld) d.alert();
    tooOld = old;
    const ask = s.service === "signed_out" && model?.providerID === "irl" && model.modelID === "irl";
    if (ask && !asked) d.signIn();
    asked = ask;
    if (s.service !== "signed_out") d.closeSignIn();
    if (s.updateAvailable && !toasted) {
      toasted = true;
      d.toast(updateToast(s.updateAvailable));
    }
    // The status line's rule: no selection counts as the IRL model.
    if (s.greeting && (!model || model.providerID === "irl")) d.greet(s.greeting.text, s.greeting.typing);
  };
}
