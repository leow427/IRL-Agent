/**
 * Keeps an early Enter for the lab's model (PA-512). OpenCode shows its input before it knows the folder's agents and
 * models. An Enter in that time is lost, or the text goes to the first model known so far, which is one outside the lab.
 * OpenCode loads this folder itself and waits for its setup before it shows the first input. The client's other window
 * part comes from OpenCode's server and starts too late for this.
 */

/** How long the lab's model may still take once OpenCode has started all plugins of a folder. */
const GRACE_MS = 3000;
const MISSING = "The lab's model did not load. A prompt now goes to the model named below the input.";

// OpenCode sets up all plugins of a window again when one is added, so what holds for the whole window is kept here.
/** The folders whose plugins have all started and which still have no model of the lab. */
const without = new Set();
/** The last early Enter, while it is kept. */
let early;
let opened = false;

export default {
  id: "irl.start",
  async setup(ctx) {
    const { location } = ctx.data;
    const loaded = (at) => Boolean(location.config.list(at) && location.agent.list(at)?.length && location.model.list(at)?.some((model) => model.providerID === "irl"));
    /** `ctx.location` is the folder on the screen. It is undefined while OpenCode still opens that folder. */
    const waits = () => !(ctx.location && (loaded(ctx.location) || without.has(ctx.location.directory)));
    /** The server lists a folder's plugins once it has started them all, and server.js makes this one a part of them. */
    const started = (at) => ctx.client.plugin.list({ location: at }).then((r) => r.data.some((plugin) => plugin.id === "irl.start"), () => false);

    /** Waits for the lab's model in the folder on the screen. However long OpenCode starts, nothing is sent to another model meanwhile. */
    const arrives = async (goesOn = () => true) => {
      let at, since;
      while (waits()) {
        // OpenCode ends only after this setup.
        if (ctx.renderer.isDestroyed || !goesOn()) return;
        if (at !== ctx.location?.directory) (at = ctx.location?.directory), (since = undefined);
        // Nothing else loads the first folder's lists this early. A list that is there or on its way is not asked for again.
        location.sync(ctx.location).catch(() => {});
        if (at && !since && (await started({ directory: at }))) since = Date.now();
        if (since && Date.now() > since + GRACE_MS) {
          without.add(at);
          ctx.ui.toast.show({ variant: "warning", message: MISSING, duration: 15_000 });
          return;
        }
        await new Promise((next) => setTimeout(next, 50));
      }
    };

    const page = () => JSON.stringify(ctx.ui.router.current());
    const text = () => ctx.renderer.currentFocusedEditor?.plainText;
    const hold = async (id) => {
      const first = !early;
      early = { id, page: page(), text: text(), folder: ctx.location?.directory };
      if (!first) return;
      await arrives(() => early.page === page());
      const last = early;
      early = undefined;
      // A prompt is sent only to the lab's model, only where Enter was pressed, and only unchanged.
      if (ctx.location && loaded(ctx.location) && last.page === page() && last.text === text() && (last.folder ?? ctx.location.directory) === ctx.location.directory) ctx.keymap.dispatch(last.id);
    };
    // The basic mode has neither the dialogs nor the menu of the slash commands.
    ctx.keymap.layer(() => ({
      priority: 1000,
      enabled: waits,
      commands: Object.entries({ "input.submit": "prompt.submit", "prompt.queue": "prompt.queue" }).map(([id, sends]) => ({ id, run: () => void hold(sends) })),
    }));

    if (opened) return;
    opened = true;
    await arrives();
  },
};
