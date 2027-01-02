import { realpath, stat, writeFile } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import nodePath, { isAbsolute, join, parse } from "node:path";
import { AckAlertsRequest, AdminBookingListQuery, CalendarQuery, CreateBlockRequest, CreateBookingRequest, CreateReportRequest, HARDWARE_WINDOWS, reportDetails, USAGE_DAYS, type ViewerLinkResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { createIrlApi, IrlApiError, isUnreachable } from "../core/api";
import { createClassifier } from "../core/classify";
import { buildContext } from "../core/context";
import { type Clock, within } from "../core/clock";
import { commandReach } from "../core/command-reach";
import { createFailureLog } from "../core/failure-log";
import { createFileStorage } from "../core/file-storage";
import { irlHeaders } from "../core/headers";
import { ATTEMPT_TIMEOUT_MS, createHoldController, errorReply } from "../core/hold";
import { guardedFolder, isInside, isPython, linkedOut, linkQuestions, linksIn, linksOut } from "../core/links";
import { createLiveStatus } from "../core/live-status";
import { createMemory, TOOL_NAME } from "../core/memory/tool";
import { carriesSecret } from "../core/secrets";
import { entersGuardedFolder, leavesWorktreeFolder } from "../core/session-move";
import { CONTACT_KEY, createAccount, type Refusal } from "../core/sign-in";
import { notifyToToast } from "../core/notify";
import { createProfile } from "../core/profile";
import { createProjectChoice } from "../core/project";
import { projectInstructions } from "../core/project-instructions";
import type { BookingInfo, NotifyEvent, StatusResponse } from "../core/replies";
import { createStore, type ClientState } from "../core/store";
import { titleFor } from "../core/title";
import { cancelledBookings, createTold } from "../core/told";
import type { IRL_RPC_CONTRACT } from "../rpc";
import { ADMIN_ONLY, ADMIN_SIGNED_OUT } from "../view/admin";
import { UPDATE_DIALOG } from "../view/greeting";
import { OLDER_SERVICE_STUDENT_ID } from "../view/people";
import { waitLine } from "../view/status-line";
import { usageFileName } from "../view/usage";
import { viewerNames } from "../view/viewers";
import { callOp, type RpcOpTable } from "./ops";
import { readOptions } from "./options";
import { tell } from "./tell";

/** The parts of OpenCode's server context the plugin uses, which the fake host implements. */
export type HostContext = Pick<Plugin.Context, "session" | "tool" | "model" | "shell" | "permission" | "rpc" | "options" | "location" | "app" | "event">;

export interface ServerDeps {
  clock: Clock;
  /** `init` carries only Bun's `timeout: false`, which other runtimes ignore. */
  fetch: (req: Request, init?: { timeout?: false }) => Promise<Response>;
  env: Record<string, string | undefined>;
  hostname: string;
  platform: NodeJS.Platform;
  /** The RPC contract as `Rpc.define` returned it, which only `server/index.ts` calls (PA-102). */
  rpc: typeof IRL_RPC_CONTRACT;
}

/** PA-92: setup never waits longer than this for the service. */
export const SETUP_WAIT_MS = 3000;
const IRL_PROVIDER = "irl";
const IRL_MODEL = "irl";

type Limits = NonNullable<ClientState["limits"]>;
/** The model's limits as the state file keeps them for the next start (PA-440). They belong to the service's address. */
const StoredLimits = z.object({ service: z.string(), context: z.number().int().positive(), output: z.number().int().positive() });

const BOOKINGS_SIGNED_OUT = "Sign in to IRL Agent to see the lab's bookings and queue.";
const BOOKINGS_OTHER_ACCOUNT = "The account that opened this screen is no longer signed in. Open it again.";
const RECORDS_SIGNED_OUT = "Sign in to IRL Agent to see your records and devices.";
const REPORT_SIGNED_OUT = "Sign in to IRL Agent to send a report.";
const NOTICE_SIGNED_OUT = "Sign in to IRL Agent to see the notice and the usage rules.";

const CHAT_OPERATION = "POST /v1/chat/completions";

/** What the status line says while the client has no status. */
const awayState = (e: unknown) => {
  if (!(e instanceof IrlApiError)) return "unreachable";
  // PA-423: a refusal with a code of a later release. With a status of 500 and above the service itself failed.
  const mismatch = e.code === "version_mismatch" || (e.code === "unknown" && e.status < 500);
  return e.code === "certificate" ? "certificate" : mismatch ? "mismatch" : "unreachable";
};

const isRefusal = (code: unknown): code is Refusal => code === "account_disabled" || code === "client_too_old";

/** The error code of a reply's error envelope, if it has one. */
async function errorCode(res: Response): Promise<unknown> {
  const body = (await res.clone().json().catch(() => null)) as { error?: { code?: unknown } } | null;
  return body?.error?.code;
}

/** The variables the launcher replaces or unsets, whose own values it records in `IRL_ORIGINAL_*` (PA-67). */
export const LAUNCHER_VARIABLES = [
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_CLI_CONFIG_CONTENT",
  "OPENCODE_DB",
  "OPENCODE_FLAGS",
  "OPENCODE_MODELS_URL",
  "OPENCODE_MODELS_PATH",
  "OPENCODE_CONFIG_PROJECT_DISABLE",
];

/** PA-93: a shell command the agent runs gets the person's own folders back, and none of the launcher's variables. */
function restoreShellEnv(env: Record<string, string | undefined>): void {
  // Only an environment the launcher made holds IRL_DATA_DIR. In it a missing record means the person had no value,
  // because cmd on Windows cannot keep an empty variable (PA-336).
  if (env.IRL_DATA_DIR !== undefined)
    for (const name of LAUNCHER_VARIABLES) {
      const own = env[`IRL_ORIGINAL_${name}`];
      if (own) env[name] = own;
      else delete env[name];
    }
  for (const name of Object.keys(env)) if (name.startsWith("IRL_") || name.startsWith("OPENCODE_DISABLE_")) delete env[name];
}

/** Whether OpenCode leaves the project's configuration out, read as OpenCode v2.5.1 does (cli/src/server-process.ts). */
const projectConfigOff = (env: ServerDeps["env"]) =>
  /^(1|true)$/i.test(env.OPENCODE_CONFIG_PROJECT_DISABLE ?? env.OPENCODE_DISABLE_PROJECT_CONFIG ?? "");

/** The OpenCode adapter of the server part. `server/index.ts` passes the real clock, fetch and environment. */
export function createServerSetup(deps: ServerDeps): (ctx: HostContext) => Promise<() => Promise<void>> {
  return async (ctx) => {
    const options = readOptions(ctx.options);
    // PA-104: the folder and the key are read before the RPC is registered, so the first snapshot is already right.
    const dataDir = deps.env.IRL_DATA_DIR;
    const storage = dataDir ? createFileStorage(dataDir, deps.clock) : null;
    const failures = dataDir ? createFailureLog(dataDir, deps.clock) : null;
    const key = async () => {
      const value = await storage?.get("device");
      const k = typeof value === "string" ? value : null;
      // Another window stored a key in place of this window's: it is adopted before it is sent, and its account read.
      if (account?.replaced(k)) account.refresh().catch(refuseFrom);
      return k;
    };
    const store = createStore();
    const apiWith = (key: () => Promise<string | null>) =>
      createIrlApi({ baseUrl: options.serviceUrl, clientVersion: options.clientVersion, fetch: deps.fetch, key, clock: deps.clock, onFailure: failures?.record });
    const api = apiWith(key);
    const account = storage
      ? createAccount({
          api,
          storage,
          store,
          clock: deps.clock,
          hostname: deps.hostname,
          platform: deps.platform,
          clientVersion: options.clientVersion,
          greetingTyping: options.greetingTyping,
          start: () => live.start(),
          stop: () => live.stop(),
          dropDevice: (k, id) => apiWith(async () => k).removeDevice(id),
        })
      : null;
    const hasKey = (await account?.load()) ?? false;
    store.update({ service: !dataDir ? "not_started" : hasKey ? "connecting" : "signed_out" });

    // Later than that of every earlier instance in this process, even when the laptop's clock is set back.
    const instance = performance.timeOrigin + performance.now();
    const ops: Partial<RpcOpTable> = {};
    /** Whether the TUI part listens for toasts, which it does before it calls. `irl run` has none, and nothing is told there. */
    let heard = false;
    let tellMissed = () => {};
    const hear = () => {
      if (heard) return;
      heard = true;
      tellMissed();
    };
    const rpc = await ctx.rpc.register(deps.rpc, {
      snapshot: async () => (hear(), { ...store.get(), instance }),
      // The contract's JSON Schema types the input as unknown, so its shape is checked here.
      call: async (request) => {
        hear();
        const { op, input } = (request ?? {}) as { op?: unknown; input?: unknown };
        const result = await callOp(ops, typeof op === "string" ? op : "", input);
        if (!result.ok && isRefusal(result.code)) refuse(result.code);
        return result;
      },
    });
    // An event the TUI part cannot receive is dropped: the next state replaces it.
    store.onChange((state) => void rpc.events.emit("state", { ...state, instance }).catch(() => {}));
    if (!account || !storage) return () => rpc.dispose();

    const service = options.serviceUrl.origin;
    const kept = StoredLimits.safeParse(await storage.get("limits").catch(() => null));
    let limits: Limits | null = kept.success && kept.data.service === service ? { context: kept.data.context, output: kept.data.output } : null;
    /** Whether the service has named its limits since the start. */
    let named = false;
    let transformed = false;
    /** Has OpenCode run the model transform again when the limits the service named are new, and keeps them. */
    const applyLimits = async ({ context, output }: Limits) => {
      named = true;
      if (limits?.context !== context || limits.output !== output) {
        limits = { context, output };
        store.update({ limits });
        if (transformed) await ctx.model.reload();
      }
      const keep = { service, context, output };
      // Without the write the next start waits, or begins with older limits.
      if (!Bun.deepEquals(await storage.get("limits").catch(() => null), keep)) await storage.set("limits", keep).catch(() => {});
    };
    const loadLimits = () => api.models().then(applyLimits);

    const hold = createHoldController({
      api,
      clock: deps.clock,
      store,
      send: (req) => deps.fetch(req, { timeout: false }),
      attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
      key,
      failed: (code) => failures?.record(CHAT_OPERATION, code),
      folder: ctx.location.directory,
    });
    // `irl run` draws no status line, and OpenCode drops this process's output, so the launcher names the terminal. The
    // name is empty for a run without one. On Windows it is always the console, and nothing is written without one.
    const terminal = deps.env.IRL_RUN_TTY;
    // PA-442: `irl mini` and `irl acp` show no card either, but a further message can follow there.
    const run = terminal !== undefined;
    if (run || deps.env.IRL_NO_CARD) {
      let shown: number | string | null = null;
      let waited = false;
      let told = Promise.resolve();
      store.onChange((s) => {
        // S-27: the agent never rejoins by itself, and a run has no Rejoin card, so a paused request ends it.
        const lost = waited;
        waited = s.hold?.mode === "waiting";
        // The next wait writes its line, also at the same place.
        if (!waited) shown = null;
        if (s.hold?.mode === "paused") return void hold.cancel(`${lost ? "You lost your place in line" : "Your turn ended"}. ${run ? "Run the command again" : "Send a message"} to wait for the machine.`);
        const text = waitLine(s, deps.clock.now() + s.clockOffset);
        // The mismatch line has no place, so it is told by its text.
        const place = s.status?.queue.your_position ?? text;
        if (!terminal || text === null || place === shown) return;
        shown = place;
        // One after the other, so that the last line names the newest place.
        told = told.then(() => tell(terminal, text)).catch(() => {});
      });
    }
    ops.rejoin = { input: z.object({}), run: async () => (await hold.rejoin(), {}) };
    ops.cancel_hold = { input: z.object({}), run: async () => (await hold.cancel(), {}) };
    // The cards' buttons (S-09, S-14, PA-35). The stream's next status shows the result.
    ops.still_here = { input: z.object({}), run: () => api.stillHere() };
    ops.here = { input: z.object({}), run: () => api.here() };
    // D-51: the student ID goes from the dialog to the service and nowhere else.
    ops.sign_in = {
      input: z.object({ student_id: z.string().trim().min(1).max(32), code: z.string().trim().max(16).optional() }),
      run: (input) => account.signIn(input),
    };

    const ask = (kind: "profile" | "project", data: Record<string, unknown>) => void rpc.events.emit("ask", { kind, data }).catch(() => {});
    const profile = createProfile({ api, storage, clock: deps.clock, userId: () => store.get().account?.userId ?? null, ask: () => ask("profile", {}) });
    const project = createProjectChoice({ api, storage, ask: (a) => ask("project", a) });
    // `/profile` shows the accepted copy even when the service cannot be reached.
    ops.profile = {
      input: z.object({ asking: z.boolean().optional() }),
      run: async (input) => ({
        accepted: await profile.accepted(),
        current: await profile.current(input.asking).catch((e: unknown) => (isUnreachable(e) ? null : Promise.reject(e))),
      }),
    };
    ops.save_profile = {
      // The TUI part checks the length first, with its own message: the service refuses a body too long as "Invalid request.".
      input: z.object({ body: z.string(), base_digest: z.string().optional() }),
      run: (input) => profile.save(input.body, input.base_digest),
    };
    ops.accept_profile = { input: z.object({ digest: z.string() }), run: async (input) => (await profile.accept(input.digest), {}) };
    ops.projects = { input: z.object({}), run: () => api.projects() };
    ops.set_project = {
      input: z.object({ directory: z.string().min(1), project_id: z.number().int().positive().nullable() }),
      run: async (input) => (await project.set(input.directory, input.project_id), {}),
    };
    ops.ack_device_notices = { input: z.object({}), run: async () => (await account.ackNotices(), {}) };

    const memory = createMemory({
      dataDir: dataDir!,
      clock: deps.clock,
      budgets: { style: options.memoryStyleBudget, project: options.memoryProjectBudget },
      storage,
      userId: () => store.get().account?.userId ?? null,
      session: async (sessionID) => {
        const s = await ctx.session.get({ sessionID });
        return { root: s.parentID === undefined, directory: s.location.directory };
      },
      toast: (message) => void rpc.events.emit("toast", { message, variant: "info" }).catch(() => {}),
      enabled: (on) => void (store.get().memoryEnabled !== on && store.update({ memoryEnabled: on })),
    });
    // A change of account shows that account's switch.
    let memoryAccount = store.get().account?.userId ?? null;
    store.onChange((s) => {
      const userId = s.account?.userId ?? null;
      if (userId !== memoryAccount) (memoryAccount = userId), void memory.refresh().catch(() => {});
    });
    await memory.refresh().catch(() => {});
    const section = z.enum(["coding", "conversation", "project"]);
    const userId = z.number().int().positive();
    // PA-117: each reads the stored key first, as a model call does, so a key another window stored in place of this
    // window's clears the account before any notes are shown or changed.
    const keyFirst = <I, O>(run: (input: I) => Promise<O>) => async (input: I) => (await key(), run(input));
    ops.memory = { input: z.object({}), run: keyFirst(() => memory.show()) };
    ops.memory_edit = {
      input: z.object({ user_id: userId, section, folder: z.string().optional(), old: z.string(), note: z.string() }),
      run: keyFirst((i) => memory.edit(i.user_id, i.section, i.folder, i.old, i.note)),
    };
    ops.memory_delete = {
      input: z.object({ user_id: userId, section, folder: z.string().optional(), note: z.string() }),
      run: keyFirst((i) => memory.remove(i.user_id, i.section, i.folder, i.note)),
    };
    ops.memory_clear_project = { input: z.object({ user_id: userId, folder: z.string().min(1) }), run: keyFirst((i) => memory.clearProject(i.user_id, i.folder)) };
    ops.memory_forget = { input: z.object({ user_id: userId }), run: keyFirst((i) => memory.forget(i.user_id)) };
    ops.memory_toggle = { input: z.object({ user_id: userId, enabled: z.boolean() }), run: keyFirst((i) => memory.toggle(i.user_id, i.enabled)) };

    // Section 10.1's booking screens. Each reads the stored key first (PA-117) and acts only for the signed-in account:
    // a change names the account its screen showed, as `/memory`'s do (PA-120). The service decides the rest.
    const scoped =
      (signedOut: string) =>
      <I, O>(run: (input: I) => Promise<O>) =>
        keyFirst(async (input: I & { user_id?: number }) => {
          const current = store.get().account?.userId ?? null;
          if (input.user_id !== undefined && input.user_id !== current) throw new IrlApiError("invalid_state", BOOKINGS_OTHER_ACCOUNT, 409);
          if (current === null) throw new IrlApiError("invalid_state", signedOut, 409);
          return run(input);
        });
    const forAccount = scoped(BOOKINGS_SIGNED_OUT);
    const bookingId = z.number().int().positive();
    ops.calendar = { input: CalendarQuery, run: forAccount((q) => api.calendar(q)) };
    ops.own_bookings = { input: z.object({}), run: forAccount(() => api.ownBookings()) };
    ops.book = { input: CreateBookingRequest.extend({ user_id: userId }), run: forAccount(({ user_id: _, ...body }) => api.book(body)) };
    ops.extend = { input: z.object({ user_id: userId, id: bookingId, end_at: z.iso.datetime() }), run: forAccount((i) => api.extend(i.id, { end_at: i.end_at })) };
    ops.cancel_booking = { input: z.object({ user_id: userId, id: bookingId }), run: forAccount(async (i) => (await api.cancelBooking(i.id), {})) };
    ops.join_queue = { input: z.object({ user_id: userId }), run: forAccount(() => api.joinQueue()) };
    ops.leave_queue = { input: z.object({ user_id: userId }), run: forAccount(() => hold.leaveQueue()) };
    // S-05: the still-there card's "Release it now" sends no account, as before. `/release` names the account it asked,
    // which must still be the signed-in one.
    const releaseFor = forAccount((i: { user_id?: number; turn_started_at?: string }) => api.release(i.turn_started_at));
    ops.release = {
      input: z.object({ user_id: userId.optional(), turn_started_at: z.iso.datetime().optional() }),
      run: (i) => (i.user_id === undefined ? keyFirst(() => api.release(i.turn_started_at))(i) : releaseFor(i)),
    };

    // `/records`, `/devices`, `/notice` and `/admin` (section 10.1), scoped as the booking screens are. Nothing reaches the
    // service while signed out.
    const forRecords = scoped(RECORDS_SIGNED_OUT);
    const forNotice = scoped(NOTICE_SIGNED_OUT);
    ops.notice = {
      input: z.object({ asking: z.boolean().optional() }),
      run: forNotice(async (i) => {
        const reader = store.get().account!.userId;
        const n = await api.notice();
        return i.asking ? { ...n, due: await account.notice.check(reader, n.notice) } : n;
      }),
    };
    ops.notice_seen = { input: z.object({ user_id: userId, notice: z.string() }), run: forNotice(async (i) => (await account.notice.seen(i.user_id, i.notice), {})) };
    ops.usage = { input: z.object({}), run: forRecords(() => api.usage()) };
    // PA-96: the whole UsageResponse, in a new file only, named for the lab's day.
    ops.save_usage = {
      input: z.object({ user_id: userId, folder: z.string().min(1) }),
      run: forRecords(async ({ user_id, folder }) => {
        if (!isAbsolute(folder)) throw new IrlApiError("invalid_state", "Give the folder as a full path. Nothing was saved.", 409);
        const { reply, sent } = await api.usageAsSent();
        // The key is read again for the request, so a key another window stored meanwhile reads another account's records.
        if (reply.account.id !== user_id) throw new IrlApiError("invalid_state", BOOKINGS_OTHER_ACCOUNT, 409);
        const tz = store.get().status?.time_zone ?? (await api.status()).time_zone;
        const path = join(folder, usageFileName(deps.clock.now(), tz));
        try {
          await writeFile(path, `${JSON.stringify(sent, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          const message =
            code === "EEXIST"
              ? `${path} already exists. Nothing was saved.`
              : code === "ENOENT" || code === "ENOTDIR"
                ? "That folder does not exist. Nothing was saved."
                : "The records could not be saved in that folder.";
          throw new IrlApiError("invalid_state", message, 409);
        }
        return { path };
      }),
    };
    // D-66. The details are read anew for each report, and the person sees them before they are sent.
    ops.report_details = {
      input: z.object({}),
      run: async () => {
        const contact = await storage.get(CONTACT_KEY).catch(() => null);
        const s = store.get();
        const details = reportDetails({
          version: options.clientVersion,
          opencode: ctx.app.version,
          platform: deps.platform,
          release: release(),
          arch: process.arch,
          env: deps.env,
          more: [`Lab service: ${s.service}${s.hold === null ? "" : `, requests ${s.hold.mode}`}`],
          failures: (await failures?.read()) ?? null,
        });
        return { details, contact: typeof contact === "string" ? contact : null };
      },
    };
    ops.send_report = {
      input: CreateReportRequest.extend({ user_id: userId.optional() }),
      run: scoped(REPORT_SIGNED_OUT)(async ({ text, details }) => (await api.report({ text, details }), {})),
    };
    // Section 5.3: the code setting is the account's, which the device list does not carry.
    ops.devices = {
      input: z.object({}),
      run: forRecords(async () => {
        const [list, me] = await Promise.all([api.devices(), api.me()]);
        return { ...list, require_code: me.user.require_code };
      }),
    };
    ops.remove_device = { input: z.object({ user_id: userId, id: z.number().int().positive() }), run: forRecords(async (i) => (await api.removeDevice(i.id), account.dropNotice(i.id), {})) };
    ops.set_require_code = { input: z.object({ user_id: userId, enabled: z.boolean() }), run: forRecords((i) => api.setRequireCode(i.enabled)) };
    // The code goes to the screen that shows it and nowhere else.
    ops.issue_code = { input: z.object({ user_id: userId }), run: forRecords(() => api.issueCode()) };
    ops.browsers = { input: z.object({}), run: forRecords(() => api.browsers()) };
    ops.browser_code = { input: z.object({ user_id: userId }), run: forRecords(() => api.browserCode()) };
    ops.sign_out_browsers = { input: z.object({ user_id: userId }), run: forRecords(() => api.signOutBrowsers()) };
    // PA-85: a staff account reaches no admin route. The service checks the role on every call anyway (section 8.2).
    const forAdmin = <I, O>(run: (input: I) => Promise<O>) =>
      scoped(ADMIN_SIGNED_OUT)(async (input: I) => {
        if (store.get().account?.role !== "admin") throw new IrlApiError("forbidden", ADMIN_ONLY, 403);
        return run(input);
      });
    ops.admin_projects = { input: z.object({}), run: forAdmin(() => api.adminProjects()) };
    ops.admin_create_project = { input: z.object({ user_id: userId, name: z.string() }), run: forAdmin((i) => api.adminCreateProject({ name: i.name })) };
    ops.admin_update_project = {
      input: z.object({ user_id: userId, id: z.number().int().positive(), name: z.string().optional(), active: z.boolean().optional() }),
      run: forAdmin(({ user_id: _, id, ...body }) => api.adminUpdateProject(id, body)),
    };
    ops.admin_users = { input: z.object({}), run: forAdmin(() => api.adminUsers()) };
    // The service checks the name and the student ID, and its refusals never quote the ID.
    const role = z.enum(["staff", "admin"]);
    const target = z.object({ user_id: userId, id: userId });
    ops.admin_create_user = {
      input: z.object({ user_id: userId, display_name: z.string(), student_id: z.string(), role }),
      run: forAdmin(({ user_id: _, ...body }) => api.adminCreateUser(body)),
    };
    ops.admin_update_user = {
      input: target.extend({ display_name: z.string().optional(), role: role.optional(), student_id: z.string().optional() }),
      run: forAdmin(({ user_id: _, id, ...body }) =>
        api.adminUpdateUser(id, body).catch((e: unknown) => {
          // PA-437: only a service from before it answers a student ID with its general message.
          const older = body.student_id !== undefined && e instanceof IrlApiError && e.message === "Invalid request.";
          throw older ? new IrlApiError("invalid_request", OLDER_SERVICE_STUDENT_ID, 400) : e;
        }),
      ),
    };
    ops.admin_disable_user = { input: target, run: forAdmin((i) => api.adminDisableUser(i.id)) };
    ops.admin_issue_code = { input: target, run: forAdmin((i) => api.adminIssueCode(i.id)) };
    ops.admin_profile = { input: z.object({ id: userId }), run: forAdmin((i) => api.adminProfile(i.id)) };
    ops.admin_put_profile = {
      input: target.extend({ body: z.string(), base_digest: z.string() }),
      run: forAdmin((i) => api.adminPutProfile(i.id, i.body, i.base_digest)),
    };
    /** This client's device. The service names it on /api/client, which refuses a client too old, unlike /api/admin. */
    const ownDevice = () =>
      api.me().then(
        (me) => me.device.id,
        (e: unknown) => (e instanceof IrlApiError && e.code === "client_too_old" ? null : Promise.reject(e)),
      );
    ops.admin_devices = {
      input: z.object({}),
      run: forAdmin(async () => {
        const [list, current_device_id] = await Promise.all([api.adminDevices(), ownDevice()]);
        return { ...list, current_device_id };
      }),
    };
    ops.admin_remove_device = {
      input: z.object({ user_id: userId, id: z.number().int().positive() }),
      run: forAdmin(async (i) => {
        const signed_out = (await ownDevice()) === i.id;
        await api.adminRemoveDevice(i.id);
        account.dropNotice(i.id);
        // As `refuse` does, but awaited, so the client is signed out when the screen hears of it.
        if (signed_out) {
          await account.refused("account_disabled");
          hold.check();
        }
        return { signed_out };
      }),
    };
    const positive = z.number().int().positive().optional();
    ops.admin_audit = {
      input: z.object({ order: z.enum(["asc", "desc"]).optional(), after_id: z.number().int().min(0).optional(), before_id: positive, limit: positive, action: z.string().optional(), id: positive }),
      run: forAdmin(async ({ id, ...q }) => {
        // Without its label a setting is shown by its key, so a page does not fail for them.
        const named = api.adminSettings().then((r) => Object.fromEntries(r.catalog.map((s) => [s.key, s.label])), () => ({}));
        // Without its label a viewer is shown by the id, as after the removal (PA-241).
        const viewers = api.adminViewers().then((r) => Object.fromEntries([...viewerNames(r.viewers)].map(([v, name]) => [`viewer:${v}`, name])), () => ({}));
        const [page, settings, people] = await Promise.all([api.adminAudit({ ...q, user_id: id }), named, viewers]);
        return { ...page, labels: { ...settings, ...people } };
      }),
    };
    ops.admin_verify_audit = { input: z.object({}), run: forAdmin(() => api.adminVerifyAudit()) };
    ops.admin_usage = { input: z.object({ days: z.literal(USAGE_DAYS) }), run: forAdmin((i) => api.adminUsage(i.days)) };
    ops.admin_hardware = { input: z.object({ window: z.enum(HARDWARE_WINDOWS) }), run: forAdmin((i) => api.adminHardware(i.window)) };
    ops.admin_system = { input: z.object({}), run: forAdmin(() => api.adminSystem()) };
    ops.admin_run_backup = { input: z.object({ user_id: userId }), run: forAdmin(() => api.adminRunBackup()) };
    ops.admin_security_events = {
      input: z.object({ limit: z.number().int().positive() }),
      run: forAdmin((i) => api.adminSecurityEvents(i.limit)),
    };
    ops.admin_alerts = { input: z.object({}), run: forAdmin(() => api.adminAlerts()) };
    ops.admin_ack_alerts = { input: AckAlertsRequest.extend({ user_id: userId }), run: forAdmin((i) => api.adminAckAlerts(i.ids)) };
    ops.admin_settings = { input: z.object({}), run: forAdmin(async () => ({ ...(await api.adminSettings()), client_version: options.clientVersion })) };
    ops.admin_set_setting = {
      input: z.object({ user_id: userId, key: z.string(), value: z.unknown() }),
      run: forAdmin(async (i) => {
        const r = await api.adminSetSetting(i.key, i.value);
        // The live status stopped when the version was refused. A key that works again starts it, as after a removal.
        if (store.get().service === "client_too_old") await account.refused("account_disabled");
        return r;
      }),
    };
    ops.admin_bookings = { input: AdminBookingListQuery, run: forAdmin((q) => api.adminBookings(q.from, q.to)) };
    ops.admin_cancel_booking = { input: target, run: forAdmin((i) => api.adminCancelBooking(i.id)) };
    ops.admin_current_turn = { input: z.object({}), run: forAdmin(() => api.adminCurrentTurn()) };
    ops.admin_end_turn = { input: z.object({ user_id: userId, turn_id: z.number().int().positive() }), run: forAdmin((i) => api.adminEndTurn(i.turn_id)) };
    ops.admin_maintenance = { input: z.object({}), run: forAdmin(() => api.adminMaintenance()) };
    ops.admin_set_maintenance_mode = { input: z.object({ user_id: userId, on: z.boolean() }), run: forAdmin((i) => api.adminSetMaintenanceMode(i.on)) };
    ops.admin_add_block = { input: CreateBlockRequest.extend({ user_id: userId }), run: forAdmin((i) => api.adminAddBlock(i.start_at, i.end_at)) };
    ops.admin_remove_block = { input: target, run: forAdmin(async (i) => (await api.adminRemoveBlock(i.id), {})) };
    ops.admin_viewers = { input: z.object({}), run: forAdmin(() => api.adminViewers()) };
    /** The service returns only the link's path. It is opened on the address this client uses (PA-237). */
    const whole = ({ path, ...r }: ViewerLinkResponse) => ({ ...r, link: new URL(path, options.serviceUrl).href });
    ops.admin_create_viewer = { input: z.object({ user_id: userId, name: z.string() }), run: forAdmin(async (i) => whole(await api.adminCreateViewer({ name: i.name }))) };
    ops.admin_issue_viewer_link = { input: target, run: forAdmin(async (i) => whole(await api.adminIssueViewerLink(i.id))) };
    ops.admin_reports = { input: z.object({}), run: forAdmin(() => api.adminReports()) };
    ops.admin_set_report = { input: target.extend({ done: z.boolean() }), run: forAdmin(async (i) => (await api.adminSetReport(i.id, i.done), {})) };
    ops.admin_delete_report = { input: target, run: forAdmin(async (i) => (await api.adminDeleteReport(i.id), {})) };
    ops.admin_remove_viewer = { input: target, run: forAdmin(async (i) => (await api.adminRemoveViewer(i.id), {})) };

    /** A refused key signs out, and a refused client version pauses the lab's model, from any reply. */
    function refuse(code: Refusal): void {
      void account!.refused(code).catch(() => {});
      // The hold's own status fetch is refused the same way, which ends every held request with that reply.
      hold.check();
    }
    const refuseFrom = (e: unknown) => {
      if (e instanceof IrlApiError && isRefusal(e.code)) refuse(e.code);
    };

    const told = createTold(storage);
    /** The warnings and cancelled bookings that this instance has told, so an event and a later reply never both do. */
    const toldHere = new Set<string>();
    const serviceNow = () => deps.clock.now() + store.get().clockOffset;
    /** The toast for an S-12 warning, a removal from the queue or a cancelled booking, if it has one. */
    const toast = (e: NotifyEvent, bookings: BookingInfo[] = []): boolean => {
      const t = notifyToToast(e, store.get(), (id) => bookings.find((b) => b.id === id)?.start_at ?? null, serviceNow());
      if (t) void rpc.events.emit("toast", { ...t, event: { id: JSON.stringify(e), instance } }).catch(() => {});
      return t !== null;
    };
    /** As `toast`, once for each `id`. One that nobody heard is told again. */
    const toastOnce = (id: string, e: NotifyEvent, bookings?: BookingInfo[]) => {
      if (!toldHere.has(id) && toast(e, bookings) && heard) toldHere.add(id);
    };

    /** Set when a stream opens, until the person's bookings were read for it. */
    let bookingsDue = false;
    /**
     * Tells every cancelled booking that this laptop has not told, and the one of a live event in any case. The service sends
     * that event only to the streams open at the moment. A failed read is tried again when the next stream opens.
     */
    const tellCancelled = async (live?: Extract<NotifyEvent, { type: "booking_cancelled" }>) => {
      const userId = store.get().account?.userId;
      const memory = `cancelled:${userId}`;
      const [bookings, known] = await Promise.all([api.ownBookings().then((r) => r.bookings, () => null), told.read(memory).catch(() => null)]);
      if (live) toastOnce(`cancelled ${live.booking_id}`, live, bookings ?? []);
      // Another window may have stored another person's key meanwhile. A person without bookings needs no memory yet.
      if (!heard || !bookings?.length || userId === undefined || store.get().account?.userId !== userId) return;
      const { all, fresh } = cancelledBookings(bookings, known, serviceNow());
      for (const b of fresh) toastOnce(`cancelled ${b.id}`, { type: "booking_cancelled", booking_id: b.id, by: b.end_reason }, bookings);
      told.add(memory, all.map((b) => b.id));
    };

    type Warning = Extract<StatusResponse["cards"][number], { type: "booking_warning" }>;
    const warningId = (c: Warning) => `${c.starts_at} ${c.minutes_before}`;
    /** S-12: tells a warning, unless this laptop has told it, and remembers it. A live event is told in every window. */
    const tellWarning = async (card: Warning, isLive: boolean) => {
      const id = warningId(card);
      const memory = `warned:${store.get().account?.userId}`;
      // Told rather than lost when the state file cannot be read.
      if (!isLive && (await told.read(memory).catch(() => null))?.includes(id)) return void toldHere.add(id);
      toastOnce(id, { type: "card", card });
      if (toldHere.has(id)) told.add(memory, [id]);
    };

    // Both need the account and a status, whose time zone the toasts name, and somebody who listens.
    tellMissed = () => {
      const { account, status } = store.get();
      if (!heard || !account || !status) return;
      // The status carries every warning that is due. Only the one with the shortest lead still matters (PA-432).
      const [due] = status.cards.filter((c) => c.type === "booking_warning").sort((a, b) => a.minutes_before - b.minutes_before);
      if (due && !toldHere.has(warningId(due))) void tellWarning(due, false);
      if (!bookingsDue) return;
      bookingsDue = false;
      void tellCancelled();
    };
    store.onChange(() => tellMissed());

    let opened = false;
    const live = createLiveStatus({
      api,
      clock: deps.clock,
      onEvent: (e) => {
        hold.onEvent(e);
        if (e.type === "device_notice") account.addNotices([e.device]);
        else if (e.type === "booking_cancelled") void tellCancelled(e);
        else if (e.type === "card" && e.card.type === "booking_warning") void tellWarning(e.card, true);
        else if (e.type !== "status") toast(e);
      },
      onStatus: (status, reachable, error) => {
        // Only a status just received tells the time: the TUI part gets old ones again.
        const clockOffset = status ? Date.parse(status.now) - deps.clock.now() : store.get().clockOffset;
        store.update({ status, clockOffset, service: reachable ? "ok" : awayState(error) });
        // A snapshot or a poll only has the hold fetch a fresh status of its own.
        if (status) hold.onEvent({ type: "status", status });
      },
      onRefused: refuse,
      // Limits loaded by setup need no second request at the first stream. The account is read at each opening.
      onOpen: () => {
        if (opened || !named) loadLimits().catch(() => {});
        opened = true;
        bookingsDue = true;
        account.refresh().catch(refuseFrom);
      },
    });

    let started = false;
    if (hasKey) {
      const loading = api.models();
      /** Settles the state with the first contact, unless the live status has done so meanwhile. */
      const firstContact = async () => {
        const result = await within(deps.clock, loading, SETUP_WAIT_MS);
        const settle = (service: ClientState["service"]) => void (store.get().service === "connecting" && store.update({ service }));
        if (result === undefined) {
          // Limits that arrive later are applied then.
          loading.then(applyLimits).catch(() => {});
          settle("unreachable");
        } else if ("value" in result) {
          settle("ok");
          await applyLimits(result.value);
        } else {
          const code = result.error instanceof IrlApiError ? result.error.code : null;
          if (isRefusal(code)) return refuse(code), false;
          settle(awayState(result.error));
        }
        return true;
      };
      // PA-440: with the limits of an earlier start nothing waits for the service.
      if (limits !== null) {
        store.update({ limits });
        firstContact().catch(() => {});
        started = true;
      } else started = await firstContact();
    } else account.watch();

    // Memory design 5.3: offered as a direct tool only, never inside Code Mode.
    const tools = await ctx.tool.transform((editor) => editor.add(memory.tool));
    // F-11: the first run finds no IRL model, and the editor is synchronous, so it reads limits loaded beforehand.
    transformed = true;
    const transform = await ctx.model.transform((editor) => {
      if (limits === null) return;
      const { context, output } = limits;
      editor.update(IRL_PROVIDER, IRL_MODEL, (model) => {
        model.limit.context = context;
        model.limit.output = output;
      });
    });

    const classifier = createClassifier(async (sessionID) => (await ctx.session.get({ sessionID })).parentID === undefined);
    /** The session's folder, whose project is declared (section 11.4). A session that cannot be read declares none. */
    const folderOf = (sessionID: string) => ctx.session.get({ sessionID }).then((s) => s.location.directory, () => null);
    // PA-106: at v2.5.1 the hook's request signal never aborts, so an interrupt reaches the hold through this event.
    const interrupts = new Map<string, Set<AbortController>>();
    const sourceOf = (sessionID: string, kind: Plugin.SessionHttpRequest["kind"]) => `${kind} ${sessionID}`;
    const events = new AbortController();
    /** A prompt has reached the agent: the request and the memory go by it from now on (PA-409). */
    const delivered = (messageID: string) => (classifier.delivered(messageID), memory.delivered(messageID));
    void (async () => {
      try {
        const types = [
          "session.inbox.delivered",
          "session.inbox.cancelled",
          "session.retry.scheduled",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
        ] as const;
        for await (const e of ctx.event.subscribe({ types, signal: events.signal })) {
          // OpenCode publishes a retry at least 1.6 seconds before it sends the request again.
          if (e.type === "session.inbox.delivered") delivered(e.data.inboxID);
          else if (e.type === "session.inbox.cancelled") classifier.cancelled(e.data.inboxID), memory.cancelled(e.data.inboxID);
          else if (e.type === "session.retry.scheduled") classifier.retrying(e.data.sessionID);
          else {
            classifier.ended(e.data.sessionID);
            for (const kind of ["primary", "compaction", "generate"] as const) hold.ended(sourceOf(e.data.sessionID, kind));
          }
          if (e.type === "session.execution.interrupted") for (const ac of interrupts.get(e.data.sessionID) ?? []) ac.abort();
        }
      } catch {
        // The subscription ends with the plugin.
      }
    })();
    /** Owner decision of 2026-12-16: the project's `AGENTS.md` loads for every model, as in plain OpenCode. */
    const addProjectInstructions = async (event: Plugin.SessionContext) => {
      // A workspace's folder is on another machine. OpenCode marks the part that holds its instructions with metadata,
      // and a request without that part, such as a generate request without history, gets none.
      if (!projectConfigOff(deps.env) || ctx.location.workspaceID !== undefined || !event.system.some((p) => p.metadata)) return;
      const files = await projectInstructions({
        directory: ctx.location.directory,
        project: ctx.location.project.directory,
        home: homedir(),
        config: deps.env.OPENCODE_CONFIG_DIR,
      });
      // OpenCode may have loaded a file already: through the person's `instructions` setting, or as a user message after
      // a read below a subfolder the session then moved to.
      const given = [...event.system, ...event.messages.flatMap((m) => (m.role === "user" ? m.content : []))].map((p) => (p.type === "text" ? p.text : ""));
      const text = files.filter((file) => !given.some((g) => g.includes(file))).join("\n\n");
      if (text === "") return;
      event.system.push({ type: "text", text });
      // The Claude Agent provider sends only this copy of the system text, made before this hook runs.
      const claude = event.options.claudeCodeInstructions;
      if (typeof claude === "string") event.options.claudeCodeInstructions = [claude, text].filter(Boolean).join("\n\n");
    };
    /** A project outside any repository has the root of the drive as its folder. */
    const projectFolder = () => (parse(ctx.location.project.directory).root === ctx.location.project.directory ? ctx.location.directory : ctx.location.project.directory);
    /** The folders a command may use: the session's, its project's, and OpenCode's own scratch folder, which plain OpenCode allows too. */
    const commandRoots = async () => {
      const own = [ctx.location.directory, projectFolder()];
      const scratch = [join(tmpdir(), "opencode"), ...(deps.platform === "win32" ? [] : ["/tmp/opencode"])];
      const roots = [...own, ...scratch];
      return [...new Set([...roots, ...(await Promise.all(roots.map((root) => realpath(root).catch(() => root))))])];
    };
    // OpenCode creates this folder before it loads a plugin, and tells the model that it is approved.
    const scratch = join(tmpdir(), "opencode");
    const scratchPaths = [scratch, await realpath(scratch).catch(() => scratch)].map((path) => `${path.replaceAll("\\", "/")}/`);
    const inScratch = (pattern: string) => scratchPaths.some((path) => pattern.startsWith(path)) && !pattern.split(/[\\/]/).includes("..");
    /** The sessions whose last model call went to the lab, because a tool call names no provider. */
    const onLab = new Set<string>();
    /** The commands that the person has allowed as a whole, each by its call. */
    const allowed = new Set<string>();
    const callOf = (source: Plugin.PermissionAssert["source"]) => `${source?.messageID} ${source?.id}`;
    const hooks = await Promise.all([
      // The kinds of request that can carry OpenCode's own instructions. Registered before the profile's hook.
      ctx.session.hook("context", addProjectInstructions),
      ctx.session.hook("compaction", addProjectInstructions),
      ctx.session.hook("generate", addProjectInstructions),
      // Memory design 5.7: a tool call names no provider, so each session's is recorded at its every model call.
      ctx.session.hook("context", (event) => {
        // PA-409: OpenCode runs this hook before every primary request, so a delivered prompt is always found in time.
        // The event serves a prompt that a compaction has already folded into its summary.
        for (const m of event.messages) if (m.id !== undefined) delivered(m.id);
        if (event.model.providerID !== IRL_PROVIDER) classifier.answeredElsewhere(event.sessionID);
        memory.onModelCall(event.sessionID, event.model.providerID);
        if (event.model.providerID !== IRL_PROVIDER) delete event.tools[TOOL_NAME];
        if (event.model.providerID === IRL_PROVIDER) onLab.add(event.sessionID);
        else onLab.delete(event.sessionID);
      }),
      ctx.session.hook("prompt", (e) => (memory.onPrompt(e), classifier.onPrompt(e))),
      // V-05: the hook never throws. Of the replies it makes itself, OpenCode retries only a failed connection's 503
      // (PA-404).
      ctx.session.hook(
        "http.request",
        async (event) => {
          const interrupt = new AbortController();
          const inSession = interrupts.get(event.sessionID) ?? new Set<AbortController>();
          interrupts.set(event.sessionID, inSession.add(interrupt));
          try {
            const kind = classifier.classify(event);
            account.endGreeting();
            if (store.get().service === "client_too_old") {
              event.response = errorReply(400, "client_too_old", UPDATE_DIALOG.message);
              return;
            }
            const k = await key();
            if (k === null || !account.adopt(k)) {
              void rpc.events.emit("ask", { kind: "sign_in", data: {} }).catch(() => {});
              event.response = errorReply(401, "account_disabled", "Sign in to IRL Agent to use the lab's model.");
              return;
            }
            const folder = await folderOf(event.sessionID);
            const projectId = folder === null ? null : await project.forDirectory(folder).catch(() => null);
            const headers = irlHeaders(event.request.headers, { key: k, clientVersion: options.clientVersion, projectId });
            const signal = AbortSignal.any([event.request.signal, interrupt.signal]);
            const response = await hold.send(new Request(event.request, { headers }), kind, signal, (as) => event.kind === "primary" && classifier.retryAs(event.sessionID, as), sourceOf(event.sessionID, event.kind));
            event.response = response;
            if (response.ok) {
              void profile.answered();
              if (folder !== null) project.answered(folder);
            }
            // The service's 401 and 426 replies carry a refusal.
            if (response.status === 401 || response.status === 426) {
              const code = await errorCode(response);
              if (isRefusal(code)) refuse(code);
            }
          } catch {
            event.response = errorReply(400, "model_unavailable", "The lab service did not answer. Try again.");
          } finally {
            inSession.delete(interrupt);
            if (inSession.size === 0) interrupts.delete(event.sessionID);
          }
        },
        { providerID: IRL_PROVIDER },
      ),
      // PA-72: the accepted profile and the notes go to every IRL call of a session, a subagent's included, and to no
      // other model. The memory tool stays only in a root session whose memory is on.
      ctx.session.hook(
        "context",
        async (event) => {
          // The key the request goes with is read first, so a key another window stored is adopted before the profile is.
          await key();
          const profileText = await profile.forSession(event.sessionID);
          const notes = await memory.context(event.sessionID);
          if (!notes.tool) delete event.tools[TOOL_NAME];
          // D-65: one agent for each person. OpenCode refuses a call of a tool that the request did not offer.
          delete event.tools.subagent;
          event.system.push(...buildContext({ profile: profileText, notes: notes.notes }));
        },
        { providerID: IRL_PROVIDER },
      ),
      // PA-77: no title request reaches the service.
      ctx.session.hook("title", (event) => void (event.result = titleFor(event.messages)), { providerID: IRL_PROVIDER }),
      ctx.shell.hook("create.before", (event) => restoreShellEnv(event.env)),
      // An automation runs later with nobody present, and OpenCode asks only when it is made: for its command, or for
      // `execute` when its script needs no other approval. The rule that lets commands run must not answer for the person.
      ctx.permission.hook("evaluate", async (event) => {
        // V-23: what the plugin found and no rule can tell.
        if (event.metadata?.must_ask === true && event.effect === "allow") event.effect = "ask";
        // The person has just answered for the whole command, so OpenCode's own question about its parts would repeat it.
        else if (event.action === "shell" && allowed.delete(callOf(event.source)) && event.effect === "ask") event.effect = "allow";
        if (["shell", "execute"].includes(event.action) && event.metadata?.unattended === true && event.effect === "allow") event.effect = "ask";
        // The shipped rule for folders outside the project also covers the scratch folder.
        if (event.action === "external_directory" && event.effect === "ask" && event.resources.every(inScratch)) event.effect = "allow";
        // `fetch` in a script has the permission of the webfetch tool, which only reads and names no method. OpenCode
        // gives the method in capitals.
        if (event.action === "webfetch" && event.effect === "allow" && !["GET", "HEAD"].includes(String(event.metadata?.method ?? "GET"))) event.effect = "ask";
        // V-23: text that the agent reads can make it put a secret of the project into an address or a search.
        if (["webfetch", "websearch"].includes(event.action) && event.effect === "allow" && (await carriesSecret(event.resources, await commandRoots(), deps.env))) event.effect = "ask";
      }),
      // Owner decision of 2026-12-16: from inside .opencode/, a write there matches none of the shipped edit rules. A
      // thrown error refuses the call, and its message reaches the model. A direct call can carry the dotted name.
      ctx.tool.hook("execute.before", async (event) => {
        const tool = event.tool.replaceAll(".", "_");
        // PA-181: a worktree outside its folder could put a repository's plugin where OpenCode loads it.
        if (tool === "opencode_worktree_create" && leavesWorktreeFolder(event.input))
          throw new Error("IRL Agent does not create a worktree outside OpenCode's worktree folder. Use a name without `..`.");
        const input = (event.input ?? {}) as { command?: unknown; workdir?: unknown; code?: unknown; action?: { type?: unknown; prompt?: unknown; to?: unknown; code?: unknown } | null };
        const source = { type: "tool", messageID: event.messageID, id: event.id } as const;
        const ask = (request: Pick<Plugin.PermissionAssert, "action" | "resources" | "save" | "metadata">) => ctx.permission.assert({ sessionID: event.sessionID, agent: event.agent, ...request, source });
        // Owner decision of 2026-12-24: commands run without a question inside the project. What OpenCode does not see
        // gets OpenCode's own question first, with its "Allow always". A refusal is thrown on and stops the call.
        if (tool === "shell" && typeof input.command === "string") {
          const roots = await commandRoots();
          const { folders, opencode, risky, plain, startsAgent } = await commandReach(
            { command: input.command, workdir: typeof input.workdir === "string" ? input.workdir : undefined },
            {
              directory: ctx.location.directory,
              roots,
              home: homedir(),
              env: deps.env,
              rules: nodePath,
              look: (path) => stat(path).then((s) => (s.isDirectory() ? "folder" : "file"), () => null),
              anyCase: deps.platform !== "linux",
              linkedOut: async (path, changes) => {
                const target = await linkedOut(path, roots);
                return target !== null && !changes && (await isPython(target)) ? null : target;
              },
              linksIn,
              // Below the home folder lie the person's own links, and folders that macOS asks about one by one.
              linksOut: async () => (isInside([projectFolder()], homedir()) ? [] : linksOut(projectFolder(), roots)),
              guarded: (path) => guardedFolder(path, { directory: ctx.location.directory, roots }),
            },
          );
          if (startsAgent && onLab.has(event.sessionID))
            throw new Error("The lab's model works alone and starts no subagents. Do the work yourself, one step after the other.");
          if (folders.length > 0) await ask({ action: "external_directory", resources: folders, save: folders });
          if (risky.length > 0) {
            await ask({ action: "shell", resources: [input.command], metadata: { must_ask: true } });
            allowed.add(callOf(source));
            return;
          }
          if (opencode.length > 0) await ask({ action: "shell", resources: opencode, save: opencode });
          if (plain.length > 0) await ask({ action: "shell", resources: plain, save: plain });
          return;
        }
        // V-23: the question of a script's `fetch` shows its address and no header.
        if (tool === "execute" && typeof input.code === "string" && (await carriesSecret([input.code], await commandRoots(), deps.env)))
          await ask({ action: "webfetch", resources: ["A script that holds a secret, as from .env"], metadata: { must_ask: true } });
        // The folder of the session that a move names, which may be another one.
        const other = (event.input as { sessionID?: unknown } | null | undefined)?.sessionID;
        const from = tool === "opencode_session_move" ? await ctx.session.get({ sessionID: typeof other === "string" ? other : event.sessionID }).then((s) => s.location.directory, () => undefined) : undefined;
        // V-23: OpenCode's file tools judge a path by its text and then follow links.
        for (const question of await linkQuestions(tool, event.input, { directory: from ?? ctx.location.directory, roots: await commandRoots(), home: homedir() })) await ask(question);
        // D-65: an automation can send its prompt to a new subagent, named in `to` or in what its script returns.
        // shortcut: a script is only searched for the word, enough while the model has no reason to hide it.
        if (tool === "automation_create" && onLab.has(event.sessionID) && /\bsubagent\b/.test(`${JSON.stringify(input.action?.to)} ${input.action?.code}`))
          throw new Error("The lab's model works alone and starts no subagents. Leave out `to`, and the prompt comes to this session.");
        // OpenCode asks nothing for an automation that sends a prompt, and the agent then runs commands on its own.
        if (tool === "automation_create" && input.action?.type === "prompt")
          return ask({ action: "shell", resources: [`Later, with nobody present: ${input.action.prompt}`], metadata: { unattended: true } });
        if (tool !== "opencode_session_move") return;
        if (await entersGuardedFolder(event.input, { from, home: homedir(), realpath }))
          throw new Error("IRL Agent does not move a session into an .opencode or .git folder. Stay in the current folder.");
      }),
    ]);

    if (started) live.start();
    return async () => {
      account.dispose();
      live.stop();
      events.abort();
      // Every request in the hooks, held or in flight, answers the 400 cancel, and a held one leaves the queue (S-25).
      for (const set of interrupts.values()) for (const ac of set) ac.abort();
      hold.dispose();
      // OpenCode exits right after the cleanup, so the queue leave is awaited, for a bounded time.
      await within(deps.clock, hold.leaving(), SETUP_WAIT_MS);
      await failures?.settled();
      await within(deps.clock, told.settled(), SETUP_WAIT_MS);
      for (const h of hooks) await h.dispose();
      await tools.dispose();
      await transform.dispose();
      await rpc.dispose();
    };
  };
}
