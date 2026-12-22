import { mock } from "bun:test";

// The TUI part draws nothing in these tests: JSX builds plain objects. Import this file first, and the TUI part with
// `await import`, so that it finds these modules.

/** The terminal's size, which OpenTUI's hook reports to a dialog. */
export const terminal = { width: 80, height: 24 };
mock.module("@opentui/solid", () => ({ useTerminalDimensions: () => () => terminal }));
const jsx = (type: unknown, props: unknown) => ({ type, props });
const runtime = () => ({ jsx, jsxs: jsx, jsxDEV: jsx, Fragment: (p: unknown) => p });
// Bun names the runtime from the nearest configuration, which differs between the root and the plugin folder.
for (const source of ["@opentui/solid", "react"]) {
  mock.module(`${source}/jsx-runtime`, runtime);
  mock.module(`${source}/jsx-dev-runtime`, runtime);
}
