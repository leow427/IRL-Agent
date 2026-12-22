import type { Rpc } from "@opencode/plugin/rpc";

const object = { type: "object" } as const;

/**
 * The plugin's one RPC, `irl` (PA-88), in JSON Schema only, as a plain object with no runtime import (PA-102). It is
 * passed to `Rpc.define` only where OpenCode runs the plugin, so tests never load OpenCode's runtime. `ClientState`
 * travels as an object whose type the TypeScript side declares.
 */
export const IRL_RPC_CONTRACT = {
  id: "irl",
  methods: {
    snapshot: { input: object, output: object },
    call: {
      input: {
        type: "object",
        properties: { op: { type: "string" }, input: object },
        required: ["op", "input"],
        additionalProperties: false,
      },
      output: {
        oneOf: [
          {
            type: "object",
            properties: { ok: { const: true }, output: object },
            required: ["ok", "output"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: { ok: { const: false }, code: { type: "string" }, message: { type: "string" }, details: object },
            required: ["ok", "code", "message"],
            additionalProperties: false,
          },
        ],
      },
    },
  },
  events: {
    state: { schema: object },
    toast: {
      schema: {
        type: "object",
        properties: {
          title: { type: "string" },
          message: { type: "string" },
          variant: { enum: ["info", "warning", "success", "error"] },
          event: object,
        },
        required: ["message", "variant"],
        additionalProperties: false,
      },
    },
    ask: {
      schema: {
        type: "object",
        properties: { kind: { enum: ["project", "profile", "notice", "sign_in", "update_needed"] }, data: object },
        required: ["kind", "data"],
        additionalProperties: false,
      },
    },
  },
} as const satisfies Rpc.PortableDefinition;
