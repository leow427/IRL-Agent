import { expect, test } from "bun:test";
import { COMMANDS } from "../../src/tui/commands";

test("10.1: the booking commands are registered with their slash names", () => {
  const slashes = COMMANDS.map((c) => c.slash).filter((s) => s !== undefined);
  expect(slashes).toEqual(expect.arrayContaining(["book", "calendar", "queue", "release", "extend", "profile", "memory"]));
  // Every command has its own id and a title for the palette.
  expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
  for (const c of COMMANDS) expect(c.title.startsWith("IRL: ")).toBe(true);
});
