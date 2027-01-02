import { Plugin } from "@opencode/plugin/tui";
import { createRoot, createSignal } from "solid-js";
import { systemClock } from "../core/clock";
import type { ClientState } from "../core/store";
import { alertBanner } from "../view/admin";
import { NOTICE_TITLE, noticeText, RECORDS_TITLE, UPDATE_DIALOG } from "../view/greeting";
import { statusLine } from "../view/status-line";
import { followColumns } from "../view/width";
import { createAdminScreens } from "./admin";
import { createBookScreen } from "./book";
import { createScope } from "./booking-scope";
import { createBrowserCommand } from "./browser";
import { createCalendarScreen } from "./calendar";
import { showCards } from "./card";
import { cardKeyLayer } from "./card-keys";
import { choiceKeyLayer, createChoice } from "./choice";
import { type AskEvent, createIrlClient } from "./client";
import { COMMANDS } from "./commands";
import { createDevicesScreen } from "./devices";
import { claimGreeting } from "./greeting";
import { createGreetingPlayer } from "./greeting-player";
import { createMemoryScreen } from "./memory";
import { createNoticeScreen } from "./notice-screen";
import { createProfileScreen, showChoice } from "./profile";
import { pickProject } from "./project-picker";
import { createQuestions } from "./questions";
import { createQueueScreen } from "./queue";
import { createReactions } from "./reactions";
import { createReportScreen } from "./report";
import { modal } from "./screen";
import { showSignIn } from "./sign-in";
import { createSignInForm, signInKeyLayer } from "./sign-in-form";
import { createUsageScreen } from "./usage";

/** What each slash command opens. The tasks that add screens fill it, with `registerScreen` from `./screen`. */
const run: Record<string, () => void> = {};
/** What each question from the server part opens. The tasks that add the dialogs fill it. */
const asks: Partial<Record<AskEvent["kind"], (data: AskEvent["data"]) => void>> = {};

/**
 * The TUI part. It does not receive the plugin's options (F-9): it reads the client state from the server part over
 * the RPC and sends button presses back over it.
 */
async function setup(ctx: Plugin.Context): Promise<Plugin.Cleanup> {
  const irl = createIrlClient(ctx);
  const events = new AbortController();
  const [state, setState] = createSignal<ClientState | null>(null);
  /** The service's time (PA-430): this laptop's clock may be wrong. */
  const clock = () => Date.now() + (state()?.clockOffset ?? 0);
  // Countdowns move every second.
  const [now, setNow] = createSignal(clock());
  const tick = setInterval(() => (setNow(clock()), reactNow()), 1000);
  // F-1: the views wrap their text to the terminal's width, and a screen draws again when it changes.
  const [columns, setColumns] = createSignal(ctx.renderer.width);
  const resized = (width: number) => setColumns(width);
  ctx.renderer.on("resize", resized);
  followColumns(columns);

  irl.onState((s) => (setState(s), setNow(clock()), reactNow()), events.signal);
  // O-5: a toast may tell of a booking an admin cancelled, which the status names only when it was the next one.
  irl.onToast((t) => (ctx.ui.toast.show(t), book.refresh(), calendar.refresh()), events.signal);
  irl.onAsk((a) => asks[a.kind]?.(a.data), events.signal);

  // The shipped configuration selects the IRL model, so no selection counts as the IRL model.
  const modelIsIrl = () => {
    const model = ctx.ui.model.current();
    return !model || model.providerID === "irl";
  };
  const line = () => {
    const s = state();
    if (s === null) return "";
    return statusLine(s, { modelIsIrl: modelIsIrl(), modelLabel: ctx.ui.model.current()?.modelID ?? "" }, now());
  };

  // D-52: any key finishes the greeting. The listener runs before the keymap's, which may stop a key it uses.
  const greeting = createGreetingPlayer(systemClock, createSignal);
  const finishGreeting = () => greeting.finish();
  ctx.renderer.keyInput.prependListener("keypress", finishGreeting);
  const greetingVisible = () => state()?.greeting != null && modelIsIrl();

  /** Who signed in here for the first time ever, whose notice welcomes them. The sign-in's answer names no account ID. */
  let welcome: string | null = null;
  const form = createSignInForm({
    createSignal,
    submit: (input) => irl.call("sign_in", input),
    done: (output, open) => {
      welcome = output.first_device ? output.display_name : null;
      // Closed by Escape meanwhile, another dialog may be on screen.
      if (open) ctx.ui.dialog.clear();
    },
  });
  asks.sign_in = () => showSignIn(ctx, form);
  const react = createReactions({
    alert: () => void ctx.ui.dialog.alert(UPDATE_DIALOG),
    toast: (t) => ctx.ui.toast.show(t),
    signIn: () => showSignIn(ctx, form),
    // PA-111: another window signed in, or this one did.
    closeSignIn: () => form.isOpen() && ctx.ui.dialog.clear(),
    greet: (text, typing) => greeting.play(text, typing),
  });
  // Run on each state and each second, which also sees a change of the selected model.
  const reactNow = () => {
    const moved = labMoved();
    if (bookings.set(userId())) (book.account(), calendar.account());
    // O-5: an admin's change to the bookings shows in the status, and the booking screens on screen read again.
    else if (moved) (book.refresh(), calendar.refresh());
    if (records.set(userId())) (profile.account(), memory.account(), usage.account(), devices.account(), noticeScreen.account(), report.account(), admin.account());
    // After the scopes: a change of account closes their dialogs, which would take the sign-in dialog opened here with them.
    react(state(), ctx.ui.model.current());
    admin.alerts();
    cards.update();
    noticeNow();
    // A question that found another dialog on screen opens once it has closed.
    questions.retry();
  };
  const userId = () => state()?.account?.userId ?? null;
  /** The last status but its clock, and whether the status has changed since it. */
  let lab = "";
  const labMoved = () => {
    const status = state()?.status;
    const seen = lab;
    lab = status ? JSON.stringify({ ...status, now: null }) : "";
    return lab !== seen;
  };

  const cards = createRoot((disposeRoot) => {
    const shown = showCards(ctx, irl, state, now, (id) => run[id]?.());
    // A plugin reload does not clear plugin dialogs: the open card is closed with its keys.
    return { keys: shown.keys, update: shown.update, dispose: () => (shown.dispose(), disposeRoot()) };
  });
  // Key layers are created here, with no Solid owner, so OpenCode attaches them to its own.
  ctx.keymap.layer(() => cardKeyLayer(cards.keys));
  ctx.keymap.layer(() => signInKeyLayer(form));
  const choice = createChoice({ createSignal, clear: () => ctx.ui.dialog.clear() });
  ctx.keymap.layer(() => choiceKeyLayer(choice));
  // Section 10.1's booking screens share one account scope, so a change of account closes any dialog of theirs.
  const bookings = createScope(() => ctx.ui.dialog.clear());
  const book = createBookScreen(ctx, irl, choice, bookings, () => (book.refresh(), calendar.refresh()), clock);
  const calendar = createCalendarScreen(ctx, irl, bookings, book, clock);
  const queue = createQueueScreen(ctx, irl, choice, bookings, state, now);
  run.book = () => book.open();
  run.calendar = () => calendar.open();
  run.queue = () => queue.open();
  run.release = () => void queue.release();
  run.extend = () => void book.extend();
  // The other screens, which show the account's own things or an admin's, share one account scope too.
  const records = createScope(() => ctx.ui.dialog.clear(), () => alertBanner(state()));
  const profile = createProfileScreen(ctx, irl, choice, records, state);
  const memory = createMemoryScreen(ctx, irl, choice, records, () => ctx.location?.directory ?? "");
  const usage = createUsageScreen(ctx, irl, choice, records, state, clock);
  const devices = createDevicesScreen(ctx, irl, choice, records, state, clock);
  const noticeScreen = createNoticeScreen(ctx, irl, records);
  const report = createReportScreen(ctx, irl, choice, records);
  const admin = createAdminScreens(ctx, irl, choice, records, state);
  run.profile = () => profile.open();
  run.memory = () => memory.open();
  run.records = () => usage.open();
  run.devices = () => devices.open();
  run.browser = createBrowserCommand(ctx, irl, choice, records, state, clock);
  run.notice = () => noticeScreen.open();
  run.report = () => report.open();
  run.admin = () => admin.open();
  // One question at a time, and none over another dialog: a dialog the host opens closes the one on screen.
  const dialogOpen = () => modal(ctx);
  const questions = createQuestions(
    (fn) => void setTimeout(fn, 0),
    () => !dialogOpen(),
  );
  // The server part's questions wait until no request is held, the agent on screen is idle and the composer is empty, so
  // they take nothing the person types.
  const calm = () => {
    const route = ctx.ui.router.current();
    // At the start of a turn OpenCode marks the session busy a moment before its status reads "running".
    const runs = (id: string) => {
      const time = ctx.data.session.get(id)?.time;
      return ctx.data.session.status(id) === "running" || (time?.busy ?? 0) > (time?.idle ?? 0);
    };
    const working = state()?.hold != null || (route.type === "session" && runs(route.sessionID));
    return !working && !ctx.renderer.currentFocusedEditor?.plainText;
  };
  // The profile is read again when the question's turn comes, so it shows the newest text, and nothing once the person
  // accepted or edited it elsewhere. A later question replaces one that waits.
  let latest: object;
  /** The changes the person has answered in this run. Each folder's server part asks about the same one (PA-402). */
  const reviewed = new Set<string>();
  const askProfile = (ready: () => boolean) => {
    const mine = (latest = {});
    const at = userId();
    // A question asked for an account that has signed out since is not shown to the next one.
    const stale = () => latest !== mine || userId() !== at || events.signal.aborted;
    questions.ask(async (done) => {
      if (stale()) return done();
      const ask = await profile.newer();
      // A dialog that opened meanwhile stays, and the queue keeps the question.
      if (stale() || ask === null || dialogOpen()) return done();
      const change = `${at}:${ask?.profile.digest}`;
      if (reviewed.has(change)) return done();
      // A sign-out closes the question, and a dialog on screen right after the close replaced it: neither is an answer.
      const closed = () => (setTimeout(() => userId() !== at || dialogOpen() || reviewed.add(change), 0), done());
      if (ask !== undefined && calm()) return profile.review(ask, closed);
      // The person is busy again, or the profile cannot be read: then it is tried again after their next message.
      let worked = ask !== undefined;
      askProfile(() => (calm() ? worked : ((worked = true), false)));
      done();
    }, ready);
  };
  asks.profile = () => askProfile(calm);
  // PA-238: the notice is asked about when it becomes due, and shown once per account in a run.
  const noticed = new Set<number>();
  let noticeOpen = false;
  /** Closes the notice if it is on screen, which confirms nothing. */
  const closeNotice = () => noticeOpen && ctx.ui.dialog.clear();
  let noticeFor: number | null = null;
  const noticeNow = () => {
    const at = state()?.noticeDue ? userId() : null;
    if (at === noticeFor) return;
    noticeFor = at;
    // Another account signed in, or another window confirmed it.
    closeNotice();
    if (at !== null && !noticed.has(at)) askNotice(at);
  };
  let latestNotice: object;
  const askNotice = (at: number) => {
    const mine = (latestNotice = {});
    const stale = () => latestNotice !== mine || noticeFor !== at || events.signal.aborted;
    // D-16: the notice follows the greeting, once it is typed out.
    const ready = () => stale() || (state()?.service === "ok" && !greeting.typing() && calm());
    questions.ask(async (done) => {
      if (stale()) return done();
      const result = await irl.call("notice", { asking: true });
      // A notice that cannot be read comes back at the next start. A dialog that opened meanwhile stays, and the queue
      // keeps the question.
      if (stale() || !result.ok || dialogOpen()) return done();
      const n = result.output;
      if (n.due === false) return done();
      if (!ready()) return askNotice(at), done();
      noticed.add(at);
      const title = welcome !== null && welcome === state()?.account?.displayName ? NOTICE_TITLE : RECORDS_TITLE;
      const spec = { text: noticeText(n, title), choose: () => void irl.call("notice_seen", { user_id: at, notice: n.notice }).then((r) => r.ok || ctx.ui.toast.show({ message: r.message, variant: "error" })) };
      noticeOpen = true;
      showChoice(ctx, choice, spec, "medium", () => ((noticeOpen = false), done()), (rows) => noticeText(n, title, rows));
    }, ready);
  };
  // PA-84: the server part asks about the folder of a request, the palette command about the TUI's own folder. The
  // command opens at once, and a question still waiting for its folder is dropped.
  const offered = new Set<string>();
  const project = (directory: string, ready?: () => boolean) =>
    void pickProject(ctx, irl, directory, (q) =>
      questions.ask((done) => {
        if (!ready) offered.add(directory);
        else if (offered.has(directory)) return done();
        return q(done);
      }, ready),
    ).catch(() => {});
  asks.project = (data) => project((data as { directory: string }).directory, calm);
  run.project = () => void (ctx.location && project(ctx.location.directory));
  const unclaimGreeting = claimGreeting(ctx, greeting.line, greetingVisible);
  // PA-68: a full-width row at the bottom of every screen, under OpenCode's own footer (F-6).
  // Without flexShrink 0, a long conversation squeezes the row to no height.
  const unslot = ctx.ui.slot({
    append: "app",
    render: () => (
      <box paddingLeft={2} flexShrink={0}>
        <text>{line()}</text>
      </box>
    ),
  });
  // "global", as OpenCode's own plugin commands: the palette and the slash list show only commands of their own mode.
  ctx.keymap.layer(() => ({
    mode: "global",
    commands: COMMANDS.map((c) => ({
      id: `irl.${c.id}`,
      title: c.title,
      palette: true,
      ...(c.slash === undefined ? {} : { slash: { name: c.slash } }),
      run: () => run[c.id]?.(),
    })),
  }));

  return () => {
    clearInterval(tick);
    events.abort();
    unslot();
    unclaimGreeting();
    cards.dispose();
    ctx.renderer.keyInput.off("keypress", finishGreeting);
    ctx.renderer.off("resize", resized);
    followColumns();
    greeting.dispose();
    questions.dispose();
    // With no account their dialogs close, and a read still under way asks nothing once it answers.
    bookings.set(null);
    records.set(null);
    if (form.isOpen() || choice.spec() !== null || questions.isOpen()) ctx.ui.dialog.clear();
    profile.unregister();
    memory.unregister();
    book.unregister();
    calendar.unregister();
    queue.unregister();
    usage.unregister();
    devices.unregister();
    noticeScreen.unregister();
    report.unregister();
    admin.unregister();
  };
}

export default Plugin.define({ id: "irl.tui", setup });
