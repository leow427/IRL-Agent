import { afterEach, expect, test } from "bun:test";
import { buildContext } from "../../src/core/context";
import { OTHER, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const PREAMBLE = "The person's profile file. It tells you who you are working with.";

async function withProfile() {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  expect(await w.call("save_profile", { body: "I work on the robot arm." })).toMatchObject({ ok: true });
  const gets = () => s.sent.filter((r) => r.path === "/api/client/profile").length;
  return { s, w, gets };
}

test("the accepted profile reaches IRL requests only", async () => {
  const { w, gets } = await withProfile();
  const irl = await w.context("ses_root");
  expect(irl[0]).toBe("You are OpenCode.");
  expect(irl[1]).toBe(`${PREAMBLE}\n\nI work on the robot arm.`);
  const before = gets();
  expect(await w.context("ses_root", OTHER)).toEqual(["You are OpenCode."]);
  // Another model's session does not even read it.
  expect(gets()).toBe(before);
});

test("PA-72: an IRL subagent's requests carry the profile", async () => {
  const { w } = await withProfile();
  expect(await w.context("ses_child")).toEqual(["You are OpenCode.", `${PREAMBLE}\n\nI work on the robot arm.`]);
});

test("buildContext puts the profile before the notes", () => {
  expect(buildContext({ profile: "P", notes: "N" })).toEqual([
    { type: "text", text: `${PREAMBLE}\n\nP` },
    { type: "text", text: "N" },
  ]);
  expect(buildContext({ profile: null, notes: null })).toEqual([]);
});

test("the profile is read once per session", async () => {
  const { w, gets } = await withProfile();
  const before = gets();
  await w.context("ses_root");
  await w.context("ses_root");
  expect(gets()).toBe(before + 1);
  await w.context("ses_child");
  expect(gets()).toBe(before + 2);
});
