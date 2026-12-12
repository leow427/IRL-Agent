import type { Plugin } from "@opencode/plugin/tui";
import { Show } from "solid-js";

/**
 * PA-90: the greeting before OpenCode's home footer and above the composer, while `visible`. Returns the function that
 * removes both.
 */
export function claimGreeting(ctx: Plugin.Context, line: () => string, visible: () => boolean): () => void {
  const render = () => (
    <Show when={visible()}>
      <box paddingLeft={2}>
        <text>{line()}</text>
      </box>
    </Show>
  );
  const claims = [ctx.ui.slot({ before: "home.footer", render }), ctx.ui.slot({ append: "session.composer.top", render })];
  return () => claims.forEach((remove) => remove());
}
