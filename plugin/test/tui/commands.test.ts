import { expect, test } from "bun:test";
import { COMMANDS } from "../../src/tui/commands";

test("10.1: the booking commands are registered with their slash names", () => {
  const slashes = COMMANDS.map((c) => c.slash).filter((s) => s !== undefined);
  expect(slashes).toEqual(expect.arrayContaining(["book", "calendar", "queue", "release", "extend", "profile", "memory"]));
  // Every command has its own id and a title for the palette.
  expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
  for (const c of COMMANDS) expect(c.title.startsWith("IRL: ")).toBe(true);
});

test("10.1: every staff command is registered with its slash name", () => {
  const slashes = COMMANDS.map((c) => c.slash).filter((s) => s !== undefined);
  const staff = ["book", "browser", "calendar", "queue", "release", "extend", "records", "devices", "profile", "memory", "notice", "report", "admin"];
  expect(slashes.toSorted()).toEqual(staff.toSorted());
  // Each slash command runs the screen of the same name.
  for (const c of COMMANDS) if (c.slash !== undefined) expect(c.id).toBe(c.slash);
});

/**
 * The slash names and aliases OpenCode v2.5.1 registers itself, read from the pinned source: the TUI's commands
 * (`slash: { name, aliases }` in `packages/tui/src`, such as `app.tsx`, and the multi-line declarations of `compact`,
 * `copy` and `export` in `routes/session/index.tsx`), the mini footer's `EXIT_COMMANDS` (`mini/footer.prompt.tsx`), the
 * server's prompt commands `init` and `review` (`packages/core/src/plugin/command.ts`), and the commands of its internal
 * plugins, `goal` (`packages/core/src/plugin/goal.ts`) and `automation` when enabled
 * (`packages/core/src/tool/plugin/automation.ts`).
 */
const OPENCODE_SLASH_NAMES = [
  ...["agents", "btw", "cd", "clear", "connect", "login", "auth", "debug", "diff", "editor", "exit", "quit", "q", "find", "fork"],
  ...["help", "highlights", "mcps", "models", "new", "open", "projects", "project", "pair", "web", "plugins", "redo", "reload"],
  ...["rename", "restart", "sessions", "resume", "continue", "settings", "skills", "stats", "status", "terminal", "themes"],
  ...["timeline", "undo", "update", "usage", "variants", "thinking", "effort", "worktrees", "init", "review"],
  ...["compact", "copy", "export", "goal", "automation"],
];

test("no IRL slash name is a name or alias of an OpenCode v2.5.1 command", () => {
  const clashes = COMMANDS.map((c) => c.slash).filter((s) => s !== undefined && OPENCODE_SLASH_NAMES.includes(s));
  expect(clashes).toEqual([]);
});
