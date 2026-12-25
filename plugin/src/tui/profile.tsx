import type { Plugin } from "@opencode/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import type { ProfileResponse } from "../core/replies";
import type { ClientState } from "../core/store";
import type { CallResult, RpcOps } from "../rpc-ops";
import type { CardText } from "../view/cards";
import { acceptanceText, changedElsewhere, changeLine, PROFILE_EDITOR, PROFILE_LIMIT, profileScreen, profileWaits, tooLong } from "../view/profile";
import type { Scope } from "./booking-scope";
import { CardView } from "./card";
import type { Choice, ChoiceSpec } from "./choice";
import type { IrlClient } from "./client";
import { createReadScreen } from "./read-screen";
import { createTextEditor } from "./text-editor";

/**
 * Shows a question as a custom dialog, with the keys of `choiceKeyLayer`. `closed` runs when the dialog closes. `fit`,
 * if given, draws the text for the terminal's height in rows, so a long text scrolls and keeps its buttons on screen.
 */
export function showChoice(
  ctx: Plugin.Context,
  choice: Choice,
  spec: ChoiceSpec,
  size: "medium" | "large" = "medium",
  closed = () => {},
  fit?: (rows: number) => CardText,
): void {
  // The host closes the dialog on screen first, which closes a choice already open, so this one opens after it.
  ctx.ui.dialog.show(
    () => {
      const terminal = useTerminalDimensions();
      return <CardView text={() => (fit ? fit(terminal().height) : spec.text)} selected={choice.selected} scrollRef={choice.attach} />;
    },
    () => (choice.closed(), closed()),
  );
  ctx.ui.dialog.set({ size });
  choice.open(spec);
}

/**
 * Saves an edit over the copy with the digest `base.digest`, and returns why it was not saved, or null. A profile that
 * changed elsewhere is refused with who changed it and when, and `base` becomes that copy: the next save replaces it
 * knowingly, and one more change in between is refused again (PA-426). After a save `base` is the copy saved, for an editor
 * that stays open.
 */
export async function saveProfile(
  base: { digest: string },
  save: (digest: string) => Promise<CallResult<ProfileResponse>>,
  reread: () => Promise<ProfileResponse | null>,
  change: (p: ProfileResponse) => string | null,
): Promise<string | null> {
  const r = await save(base.digest);
  // Saved or refused, the screen behind the editor shows the service's copy again, so `e` starts from it.
  const reading = reread();
  if (r.ok) return (base.digest = r.output.digest), null;
  const p = r.details?.reason === "profile_changed" ? await reading : null;
  if (p === null) return r.message;
  base.digest = p.digest;
  return changedElsewhere(change(p));
}

type Shown = RpcOps["profile"]["output"];
/** What the review shows: the accepted body, and the changed profile with its digest and who changed it. */
type ProfileAsk = { accepted: string | null; profile: ProfileResponse };

/**
 * `/profile` (section 9.7) and the acceptance of a changed profile (PA-82). The screen shows the accepted profile, `a`
 * reviews a newer one, and `e` edits in a full-screen text area (PA-97), where Ctrl+S saves and Escape asks before
 * discarding changes. A save counts as accepting, so a newer profile is reviewed before it can be edited. Everything
 * shown belongs to the account of `scope`. Call it from the top level of setup, as `registerScreen` needs.
 */
export function createProfileScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const tz = () => state()?.status?.time_zone ?? null;
  const error = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  const show = (spec: ChoiceSpec, size: "medium" | "large", closed = () => {}, fit?: (rows: number) => CardText): void =>
    void scope.dialog(() => new Promise<void>((done) => showChoice(ctx, choice, spec, size, () => (done(), closed()), fit)));

  const editor = createTextEditor(ctx, choice, (spec) => show(spec, "medium"));

  /** Section 9.7: shows the change and asks the person to accept it. "Not now" is selected first. */
  function review(ask: ProfileAsk, done?: () => void, accepted = () => {}): void {
    const choose = async (button: number) => {
      if (button !== 0) return;
      const r = await irl.call("accept_profile", { digest: ask.profile.digest });
      if (!r.ok) error(r.message);
      // Read again after a refusal too: the profile may have changed once more.
      if (screen.isOpen()) await screen.load();
      if (r.ok && screen.isOpen()) accepted();
    };
    const zone = tz();
    show({ text: acceptanceText(ask.accepted, ask.profile, zone), initial: 1, choose }, "large", done, (rows) =>
      acceptanceText(ask.accepted, ask.profile, zone, rows),
    );
  }
  const waits = (s: Shown) => profileWaits(s.accepted?.body ?? null, s.current);
  const askOf = (s: Shown): ProfileAsk => ({ accepted: s.accepted?.body ?? null, profile: s.current! });

  function startEditing(s: Shown | undefined): void {
    if (!s?.current) return;
    const at = scope.account();
    const base = { digest: s.current.digest };
    const reread = async () => {
      const r = scope.account() === at ? await screen.load() : null;
      return r?.ok ? r.value.current : null;
    };
    editor.open({
      title: PROFILE_EDITOR.title,
      body: s.current.body,
      async onSave(body) {
        if (body.length > PROFILE_LIMIT) return tooLong(body.length);
        const refusal = await saveProfile(base, (base_digest) => irl.call("save_profile", { body, base_digest }), reread, (p) => changeLine(p, tz()));
        if (refusal === null && scope.account() === at) ctx.ui.toast.show({ message: PROFILE_EDITOR.saved, variant: "success" });
        return refusal;
      },
      onClose: () => void screen.load(),
    });
  }

  const screen = createReadScreen(ctx, irl, scope, {
    name: "profile",
    op: "profile",
    editor,
    view: (s) => profileScreen({ accepted: s.accepted, current: s.current, tz: tz() }),
    keys: ({ shown }) => [
      {
        id: "irl.profile.accept",
        title: "Review and accept the newer profile",
        bind: "a",
        run: () => {
          const s = shown()?.value;
          if (s === undefined || !waits(s)) return false;
          review(askOf(s));
        },
      },
      {
        id: "irl.profile.edit",
        title: "Edit the profile",
        bind: "e",
        run: () => {
          const s = shown()?.value;
          if (!s?.current) return false;
          if (!waits(s)) return startEditing(s);
          // A newer profile is reviewed first, and edited once accepted. "Not now" stays on the screen.
          review(askOf(s), undefined, () => {
            const now = shown()?.value;
            if (now && !waits(now)) startEditing(now);
          });
        },
      },
    ],
  });

  return {
    ...screen,
    review,
    /** The newer profile that waits for acceptance now, null when none does, or undefined when it cannot be read. */
    async newer(): Promise<ProfileAsk | null | undefined> {
      const r = await irl.call("profile", { asking: true });
      const s = r.ok ? r.output : null;
      if (!s?.current) return undefined;
      return waits(s) ? askOf(s) : null;
    },
  };
}
