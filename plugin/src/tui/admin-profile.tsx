import type { Plugin } from "@opencode/plugin/tui";
import type { ProfileResponse } from "../core/replies";
import type { ClientState } from "../core/store";
import { adminProfileNote, lastChange, PEOPLE_COPY, profileLines } from "../view/people";
import { PROFILE_LIMIT, tooLong } from "../view/profile";
import { adminListScreen, read } from "./admin-list";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { saveProfile } from "./profile";
import { modal } from "./screen";
import { createTextEditor } from "./text-editor";

/** A person as the People screen names them. */
export type Person = { id: number; name: string };

/**
 * The screen of one person's profile, opened from the People screen (PA-221): read-only until `e`, which opens the text
 * area. A save carries the digest of the copy shown, as `saveProfile` says. Call it from the top level of setup.
 */
export function createAdminProfileScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  let person: Person | null = null;
  const editor = createTextEditor(ctx, choice, (spec) => void ask(ctx, choice, scope, spec.text, spec.initial ?? 0).then((button) => button !== undefined && spec.choose(button)));

  const list = adminListScreen<{ person: Person; profile: ProfileResponse }, number>(ctx, scope, {
    name: "admin_profile",
    title: "Profile",
    async load() {
      const p = person;
      if (p === null) return { ok: false, message: PEOPLE_COPY.noProfile };
      const r = await read(irl, "admin_profile", { id: p.id });
      return r.ok ? { ok: true, value: { person: p, profile: r.value } } : r;
    },
    view: (data) => ({ header: profileLines(data.person.name, data.profile, state()?.status?.time_zone ?? null), rows: [] }),
    editor,
    actions: [
      {
        id: "edit",
        key: "e",
        label: "edit",
        run: (c) => {
          if (modal(ctx)) return false;
          const { person: p, profile } = c.data;
          const base = { digest: profile.digest };
          const reread = async () => {
            const r = scope.account() === c.at ? await c.reload() : null;
            return r?.ok ? r.value.profile : null;
          };
          editor.open({
            title: PEOPLE_COPY.editTitle(p.name),
            note: adminProfileNote(p.name),
            body: profile.body,
            async onSave(body) {
              if (body.length > PROFILE_LIMIT) return tooLong(body.length);
              // An unchanged profile asks the person nothing. After a refusal the same text replaces the change elsewhere.
              if (body === profile.body && base.digest === profile.digest) return null;
              const save = (base_digest: string) => irl.call("admin_put_profile", { user_id: c.at, id: p.id, body, base_digest });
              const refusal = await saveProfile(base, save, reread, (now) => lastChange(now, state()?.status?.time_zone ?? null));
              if (refusal === null && scope.account() === c.at) ctx.ui.toast.show({ message: PEOPLE_COPY.saved(p.name), variant: "success" });
              return refusal;
            },
            onClose: () => void c.reload(),
          });
        },
      },
    ],
  });
  return {
    open(p: Person) {
      // An edit left through the palette is not lost to another person's profile.
      if (editor.editing() !== null && p.id !== person?.id) {
        if (editor.changed()) ctx.ui.toast.show({ message: PEOPLE_COPY.unsaved(person!.name), variant: "error" });
        else editor.drop();
      }
      if (editor.editing() === null) person = p;
      list.open();
    },
    // Another admin did not ask for this profile (section 10.3).
    account: () => ((person = null), list.account()),
    unregister: list.unregister,
  };
}
