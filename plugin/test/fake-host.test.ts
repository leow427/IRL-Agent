import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { IRL_RPC_CONTRACT } from "../src/rpc";
import { createFakeHost } from "./support/fake-host";

const contextEvent = (providerID: string): Plugin.SessionContext => ({
  sessionID: "s1",
  agent: "build",
  model: { id: "m", providerID },
  system: [],
  messages: [],
  options: {},
  tools: {},
});

test("the fake host runs a provider-scoped session hook only for that provider", async () => {
  const host = createFakeHost();
  const seen: string[] = [];
  await host.ctx.session.hook("context", (e) => void seen.push(`irl:${e.model.providerID}`), { providerID: "irl" });
  const all = await host.ctx.session.hook("context", (e) => void seen.push(`all:${e.model.providerID}`));
  await host.fireSession("context", contextEvent("irl"));
  await host.fireSession("context", contextEvent("other"));
  await all.dispose();
  await host.fireSession("context", contextEvent("other"));
  expect(seen).toEqual(["irl:irl", "all:irl", "all:other"]);
});

test("the fake host applies tool transforms and answers registered RPC methods", async () => {
  const host = createFakeHost();
  await host.ctx.tool.transform((t) => t.add({ name: "remember", description: "d", input: { type: "object" }, execute: async () => ({ content: "ok" }) }));
  await host.ctx.tool.transform((t) => t.remove("bash"));
  expect(host.tools([{ id: "bash", name: "bash", description: "", input: {} }]).map((t) => t.id)).toEqual(["remember"]);

  const reg = await host.ctx.rpc.register(IRL_RPC_CONTRACT, {
    snapshot: async () => ({ service: "not_started" }),
    call: async () => ({ ok: false, code: "unknown", message: "Unknown operation." }),
  });
  expect(await host.rpcCall("irl", "snapshot", {})).toEqual({ service: "not_started" });
  await reg.events.emit("toast", { message: "Saved.", variant: "success" });
  expect(host.rpcEvents()).toEqual([{ id: "irl", name: "toast", data: { message: "Saved.", variant: "success" } }]);
});
