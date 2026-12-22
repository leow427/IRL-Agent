import type { AdminDevice } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { AdminUser } from "../core/replies";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { accountNames } from "../view/admin";
import { afterAddPrompt, codeShown, disableConfirm, PEOPLE_COPY, peopleView, QUESTION_NAME_WIDTH, roleConfirm } from "../view/people";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListAction, type ListCtx, read } from "./admin-list";
import { createAdminProfileScreen, type Person } from "./admin-profile";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./screen";

type Data = { users: AdminUser[]; devices: AdminDevice[] };
type Ctx = ListCtx<Data, number>;

/** The people's names in questions, two of one name told apart. */
const namesOf = (users: AdminUser[]) => accountNames(users.map((u) => [u.id, u.display_name]), QUESTION_NAME_WIDTH);

/**
 * The People screen of `/admin` (section 10.2): `a` adds a person, and for the selected one `n` renames, `i` corrects
 * the student ID, `o` changes the role, `c` issues a one-time code, `p` opens the profile and `x` disables. The student ID goes from its prompt to the
 * service, and a code from the service to its dialog, and neither is kept. Call it from the top level of setup.
 */
export function createAdminPeopleScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const profile = createAdminProfileScreen(ctx, irl, choice, scope, state);
  const tz = () => state()?.status?.time_zone ?? null;
  const { busy, once, change, confirmed, typed, name, reset } = createListActions(ctx, irl, choice, scope);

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

  async function correctStudentId(c: Ctx, _: AdminUser, p: Person): Promise<void> {
    const student_id = await typed(c, PEOPLE_COPY.studentId(p.name));
    if (student_id === undefined) return;
    // The list shows no student ID, so only this says that it was saved.
    if ((await change(c, "admin_update_user", { user_id: c.at, id: p.id, student_id })) !== null) ctx.ui.toast.show({ message: PEOPLE_COPY.studentIdSaved(p.name), variant: "success" });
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
      if (u === undefined || busy()) return false;
      if (u.status === "disabled") return c.say(PEOPLE_COPY.disabled);
      if (u.status === "unknown" || u.role === "unknown") return c.say(PEOPLE_COPY.notKnown);
      return once(() => run(c, u, { id: u.id, name: namesOf(c.data.users).get(u.id)! }));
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
        run: (c) => once(() => add(c)),
      },
      onPerson("rename", "n", "rename", rename),
      onPerson("student_id", "i", "correct the ID", correctStudentId),
      onPerson("role", "o", "change the role", changeRole),
      onPerson("code", "c", "issue a code", (c, _, p) => issueCode(c, p)),
      onPerson("profile", "p", "profile", async (_c, _u, p) => profile.open(p)),
      onPerson("disable", "x", "disable", disable),
    ],
  });
  return {
    open: list.open,
    account: () => (reset(), list.account(), profile.account()),
    unregister: () => (list.unregister(), profile.unregister()),
  };
}
