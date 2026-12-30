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
/** The last early Enter of each folder. */
const early = new Map();
let opened = false;

export default {
  id: "irl.start",
  async setup(ctx) {
    const { location } = ctx.data;
    const folder = () => ctx.location ?? location.default();
    const loaded = (at) => Boolean(location.config.list(at) && location.agent.list(at)?.length && location.model.list(at)?.some((model) => model.providerID === "irl"));
    const waits = (at) => !loaded(at) && !without.has(at.directory);
    /** The server lists a folder's plugins once it has started them all, and server.js makes this one a part of them. */
    const started = (at) => ctx.client.plugin.list({ location: at }).then((r) => r.data.some((plugin) => plugin.id === "irl.start"), () => false);

    /** Whether the lab's model came. However long OpenCode starts, nothing is sent to another model meanwhile. */
    const arrives = async (at) => {
      let since;
      while (waits(at)) {
        // OpenCode ends only after this setup.
        if (ctx.renderer.isDestroyed) return false;
        // Nothing else loads the first folder's lists this early. A list that is there or on its way is not asked for again.
        location.sync(at).catch(() => {});
        if (!since && (await started(at))) since = Date.now();
        if (since && Date.now() > since + GRACE_MS) {
          without.add(at.directory);
          ctx.ui.toast.show({ variant: "warning", message: MISSING, duration: 15_000 });
          return false;
        }
        await new Promise((next) => setTimeout(next, 50));
      }
      return loaded(at);
    };

    /** What the person sees around the text. A prompt is sent only where Enter was pressed, and only unchanged. */
    const place = () => JSON.stringify([folder().directory, ctx.ui.router.current(), ctx.renderer.currentFocusedEditor?.plainText]);
    const hold = async (id) => {
      const at = folder();
      const first = !early.has(at.directory);
      early.set(at.directory, { id, place: place() });
      if (!first) return;
      const came = await arrives(at);
      const last = early.get(at.directory);
      early.delete(at.directory);
      if (came && last.place === place()) ctx.keymap.dispatch(last.id);
    };
    // The basic mode has neither the dialogs nor the menu of the slash commands.
    ctx.keymap.layer(() => ({
      priority: 1000,
      enabled: () => waits(folder()),
      commands: Object.entries({ "input.submit": "prompt.submit", "prompt.queue": "prompt.queue" }).map(([id, sends]) => ({ id, run: () => void hold(sends) })),
    }));

    if (opened) return;
    opened = true;
    await arrives(folder());
  },
};
