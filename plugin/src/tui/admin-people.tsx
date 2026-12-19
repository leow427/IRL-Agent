import type { AdminDevice, AdminUser } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { accountNames } from "../view/admin";
import { CHOICE_TEXT_WIDTH } from "../view/booking";
import { afterAddPrompt, codeShown, disableConfirm, DISPLAY_NAME_MAX, PEOPLE_COPY, peopleView, QUESTION_NAME_WIDTH, roleConfirm } from "../view/people";
import { wrapText } from "../view/width";
import { adminListScreen, type ListAction, type ListCtx, read } from "./admin-list";
import { createAdminProfileScreen, type Person } from "./admin-profile";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./read-screen";

type Data = { users: AdminUser[]; devices: AdminDevice[] };
type Ctx = ListCtx<Data, number>;
type ChangeOp = "admin_create_user" | "admin_update_user" | "admin_disable_user" | "admin_issue_code";

/** The people's names in questions, two of one name told apart. */
const namesOf = (users: AdminUser[]) => accountNames(users.map((u) => [u.id, u.display_name]), QUESTION_NAME_WIDTH);

/**
 * The People screen of `/admin` (section 10.2): `a` adds a person, and for the selected one `n` renames, `o` changes the
 * role, `c` issues a one-time code, `p` opens the profile and `x` disables. The student ID goes from its prompt to the
 * service, and a code from the service to its dialog, and neither is kept. Call it from the top level of setup.
 */
export function createAdminPeopleScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const profile = createAdminProfileScreen(ctx, irl, choice, scope, state);
  const tz = () => state()?.status?.time_zone ?? null;
  /** The action that runs, until its last request answers: a second key press meanwhile starts none. */
  let running: object | null = null;
  function once(action: () => Promise<void>): void {
    const mine = (running = {});
    void action().finally(() => void (running === mine && (running = null)));
  }

  /** Runs one change and reads the list again, accepted or refused. Null when it was refused or the account changed. */
  async function change<K extends ChangeOp>(c: Ctx, op: K, input: RpcOps[K]["input"]): Promise<RpcOps[K]["output"] | null> {
    const r = await irl.call(op, input);
    if (scope.account() !== c.at) return null;
    if (!r.ok) c.say(r.message);
    void c.reload();
    return r.ok ? (r.output as RpcOps[K]["output"]) : null;
  }

  /** What was typed, or undefined when the prompt was closed, left empty or the account changed. */
  async function typed(c: Ctx, prompt: { title: string; description: string; value?: string }): Promise<string | undefined> {
    if (modal(ctx)) return undefined;
    const text = (await scope.dialog(() => ctx.ui.dialog.prompt(prompt)))?.trim();
    return text && scope.account() === c.at ? text : undefined;
  }

  async function name(c: Ctx, prompt: { title: string; description: string; value?: string }): Promise<string | undefined> {
    const text = await typed(c, prompt);
    // The service answers a name too long only with "Invalid request.".
    if (text !== undefined && text.length > DISPLAY_NAME_MAX) return void c.say(PEOPLE_COPY.tooLong);
    return text;
  }

  async function confirmed(c: Ctx, title: string, text: string, buttons: string[], yes: 0 | 1): Promise<boolean> {
    const pressed = await ask(ctx, choice, scope, { title, lines: wrapText(text, CHOICE_TEXT_WIDTH), buttons }, 1 - yes);
    return pressed === yes && scope.account() === c.at;
  }

  async function issueCode(c: Ctx, p: Person): Promise<void> {
    const r = await change(c, "admin_issue_code", { user_id: c.at, id: p.id });
    if (r === null) return;
    if (modal(ctx)) return c.say(PEOPLE_COPY.codeHidden);
    await scope.dialog(() => ctx.ui.dialog.alert({ title: PEOPLE_COPY.codeTitle, message: codeShown(p.name, r.code, Date.parse(r.expires_at), tz()) }));
  }

  async function add(c: Ctx): Promise<void> {
    const display_name = await name(c, PEOPLE_COPY.addName);
    if (display_name === undefined) return;
    const student_id = await typed(c, PEOPLE_COPY.addStudentId);
    if (student_id === undefined || modal(ctx)) return;
    const options = [{ title: "Staff", value: "staff" as const }, { title: "Admin", value: "admin" as const }];
    const role = await scope.dialog(() => ctx.ui.dialog.select({ title: PEOPLE_COPY.addRole, options }));
    if (role === undefined || scope.account() !== c.at) return;
    const r = await change(c, "admin_create_user", { user_id: c.at, display_name, student_id, role });
    if (r === null) return;
    const person = { id: r.user.id, name: namesOf([...c.data.users, r.user]).get(r.user.id)! };
    const offer = afterAddPrompt({ ...r.user, display_name: person.name });
    if (offer !== null && (await confirmed(c, PEOPLE_COPY.codeTitle, offer, PEOPLE_COPY.codeButtons, 0))) await issueCode(c, person);
  }

  async function rename(c: Ctx, u: AdminUser): Promise<void> {
    const display_name = await name(c, { ...PEOPLE_COPY.rename, value: u.display_name });
    if (display_name !== undefined && display_name !== u.display_name) await change(c, "admin_update_user", { user_id: c.at, id: u.id, display_name });
  }

  async function changeRole(c: Ctx, u: AdminUser, p: Person): Promise<void> {
    const role = u.role === "admin" ? "staff" : "admin";
    if (await confirmed(c, PEOPLE_COPY.roleTitle, roleConfirm(p.name, role), PEOPLE_COPY.roleButtons, 0)) await change(c, "admin_update_user", { user_id: c.at, id: u.id, role });
  }

  async function disable(c: Ctx, u: AdminUser, p: Person): Promise<void> {
    const buttons = PEOPLE_COPY.disableButtons(u.display_name);
    if (await confirmed(c, PEOPLE_COPY.disableTitle, disableConfirm(p.name), buttons, 1)) await change(c, "admin_disable_user", { user_id: c.at, id: u.id });
  }

  /** An action on the selected person, who must not be disabled. */
  const onPerson = (id: string, key: string, label: string, run: (c: Ctx, u: AdminUser, p: Person) => Promise<void>): ListAction<Data, number> => ({
    id,
    key,
    label,
    row: true,
    run: (c) => {
      const u = c.data.users.find((x) => x.id === c.selected);
      if (u === undefined || running !== null || modal(ctx)) return false;
      if (u.status === "disabled") return c.say(PEOPLE_COPY.disabled);
      once(() => run(c, u, { id: u.id, name: namesOf(c.data.users).get(u.id)! }));
    },
  });

  const list = adminListScreen<Data, number>(ctx, scope, {
    name: "admin_people",
    title: "People",
    async load() {
      const [users, devices] = await Promise.all([read(irl, "admin_users", {}), read(irl, "admin_devices", {})]);
      if (!users.ok) return users;
      if (!devices.ok) return devices;
      return { ok: true, value: { users: users.value.users, devices: devices.value.devices } };
    },
    view: (data, selected) => {
      const v = peopleView(data.users, data.devices, { selfUserId: scope.account(), tz: tz() });
      return { ...v, detail: selected === null ? [] : v.detail(selected) };
    },
    actions: [
      {
        id: "add",
        key: "a",
        label: "add",
        run: (c) => {
          if (running !== null || modal(ctx)) return false;
          once(() => add(c));
        },
      },
      onPerson("rename", "n", "rename", rename),
      onPerson("role", "o", "change the role", changeRole),
      onPerson("code", "c", "issue a code", (c, _, p) => issueCode(c, p)),
      onPerson("profile", "p", "profile", async (_c, _u, p) => profile.open(p)),
      onPerson("disable", "x", "disable", disable),
    ],
  });
  return {
    open: list.open,
    account: () => ((running = null), list.account(), profile.account()),
    unregister: () => (list.unregister(), profile.unregister()),
  };
}
