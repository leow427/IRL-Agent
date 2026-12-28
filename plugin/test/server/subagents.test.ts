import { afterEach, expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { IRL, OTHER, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function client() {
  const { host } = await pluginWindow(await pluginService(cleanups), cleanups);
  /** Fires the `context` hook of a model call and returns the tools that the model is offered. */
  const offered = async (model: Plugin.ModelRef, sessionID = "ses_root") => {
    const event: Plugin.SessionContext = {
      sessionID,
      agent: "build",
      model,
      system: [],
      messages: [],
      options: {},
      tools: { subagent: { description: "subagent", input: {} }, read: { description: "read", input: {} } },
    };
    await host.fireSession("context", event);
    return Object.keys(event.tools);
  };
  const automate = (action: unknown) =>
    host.fireTool("execute.before", { tool: "automation.create", input: { name: "n", action }, codemode: true, sessionID: "ses_root", agent: "build", messageID: "msg_1", id: "call_1" });
  const shell = (command: string) =>
    host.fireTool("execute.before", { tool: "shell", input: { command }, codemode: false, sessionID: "ses_root", agent: "build", messageID: "msg_1", id: "call_1" });
  return { host, offered, automate, shell };
}

test("D-65: the lab's model is offered no subagent tool, and another model keeps it", async () => {
  const { offered } = await client();
  expect(await offered(IRL)).toEqual(["read"]);
  expect(await offered(IRL, "ses_child")).toEqual(["read"]);
  expect(await offered(OTHER)).toEqual(["subagent", "read"]);
});

test("D-65: the lab's model makes no automation that starts a subagent, and another model may", async () => {
  const { host, offered, automate } = await client();
  const actions = [
    { type: "prompt", prompt: "look around", to: { subagent: "explore" } },
    { type: "code", code: "return { send: { prompt: 'look around', to: { subagent: 'explore' } } }" },
  ];
  await offered(IRL);
  for (const action of actions) await expect(automate(action)).rejects.toThrow("no subagents");
  expect(host.asked()).toEqual([]);
  // The rest of the automations work as before.
  await automate({ type: "prompt", prompt: "look around" });
  await automate({ type: "prompt", prompt: "look around", to: { session: "ses_root" } });
  await automate({ type: "code", code: "return { send: { prompt: 'look around' } }" });
  expect(host.asked()).toHaveLength(2);
  // The session goes on with another model.
  await offered(OTHER);
  for (const action of actions) await automate(action);
});

test("D-65: the lab's model starts no second agent through the shell, and another model may", async () => {
  const { host, offered, shell } = await client();
  await offered(IRL);
  for (const command of ['irl run "x"', "opencode -m a/b run x"]) await expect(shell(command)).rejects.toThrow("no subagents");
  await shell("opencode --version");
  // The session goes on with another model.
  await offered(OTHER);
  await shell('irl run "x"');
  expect(host.asked()).toEqual([]);
});
