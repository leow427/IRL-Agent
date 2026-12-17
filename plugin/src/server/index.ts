import { hostname } from "node:os";
import { Plugin } from "@opencode/plugin";
import { Rpc } from "@opencode/plugin/rpc";
import { systemClock } from "../core/clock";
import { IRL_RPC_CONTRACT } from "../rpc";
import { createServerSetup } from "./setup";

export default Plugin.define({
  id: "irl",
  setup: createServerSetup({
    clock: systemClock,
    fetch: (req, init) => fetch(req, init),
    env: process.env,
    hostname: hostname(),
    platform: process.platform,
    rpc: Rpc.define(IRL_RPC_CONTRACT),
  }),
});
