/**
 * Keeps an early Enter (PA-498). OpenCode v2.5.1 shows its input before the server has told it the folder's agents,
 * settings and the lab's model. Enter then does nothing, or sends the text to the first model known so far, a free one of
 * OpenCode's hosted service.
 *
 * OpenCode shows its first input only after the setup of the plugins it finds in this folder, so this one waits in its
 * setup. The client's own plugin comes later, from the server. In a folder opened after that, the input shows at once,
 * and an Enter waits here instead. `location.config` is not in the plugin interface: recheck it when the pin is raised.
 */
const LIMIT_MS = 30_000;

export default {
  id: "irl.start",
  async setup(ctx) {
    const { location } = ctx.data;
    const loaded = (at) => Boolean(location.config.list(at) && location.agent.list(at)?.length && location.model.list(at)?.some((model) => model.providerID === "irl"));
    /**
     * False after the limit, so that a client whose settings remove the lab's model still opens, and when the person quits,
     * because OpenCode ends only after this setup.
     */
    const until = async (done) => {
      for (const end = Date.now() + LIMIT_MS; !done(); await new Promise((next) => setTimeout(next, 50))) if (ctx.renderer.isDestroyed || Date.now() > end) return false;
      return true;
    };

    const without = new Set();
    const waits = () => !(ctx.location && (loaded(ctx.location) || without.has(ctx.location.directory)));
    const text = () => ctx.renderer.currentFocusedEditor?.plainText;
    let held = false;
    const hold = async () => {
      if (held) return;
      held = true;
      const typed = text();
      const ready = await until(() => !waits());
      held = false;
      // Nothing is sent to a model the person has not seen. The next Enter works as without this plugin.
      if (!ready) return void (ctx.location && without.add(ctx.location.directory));
      // A person who went on typing presses Enter again.
      if (text() === typed) ctx.keymap.dispatch("prompt.submit");
    };
    // The basic mode has neither the dialogs nor the menu of the slash commands.
    ctx.keymap.layer(() => ({ priority: 1000, enabled: waits, commands: ["input.submit", "prompt.queue"].map((id) => ({ id, run: () => void hold() })) }));

    // Nothing else loads the first folder's lists this early. A list that is there or on its way is not asked for again.
    await until(() => (location.sync().catch(() => {}), loaded()));
  },
};
