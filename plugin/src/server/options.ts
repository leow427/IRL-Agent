import { parseServiceUrl } from "../core/service-url";

export interface PluginOptions {
  serviceUrl: URL;
  clientVersion: string;
  greetingTyping: boolean;
  memoryStyleBudget: number;
  memoryProjectBudget: number;
}

const VERSION = /^\d+\.\d+\.\d+$/;

function budget(raw: Record<string, unknown>, name: string): number {
  const value = raw[name] ?? 2000;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw new Error(`The IRL plugin option ${name} must be a positive whole number.`);
  return value;
}

/** The plugin's options from the shipped `opencode.jsonc`. Each invalid option stops setup with a message naming it. */
export function readOptions(raw: Record<string, unknown>): PluginOptions {
  const url = raw.service_url;
  if (url === undefined || url === null || url === "") throw new Error("The IRL plugin needs the option service_url.");
  if (typeof url !== "string") throw new Error("The IRL plugin option service_url must be a text address.");
  const version = raw.client_version;
  if (typeof version !== "string" || !VERSION.test(version)) throw new Error("The IRL plugin option client_version must be MAJOR.MINOR.PATCH.");
  const typing = raw.greeting_typing ?? true;
  if (typeof typing !== "boolean") throw new Error("The IRL plugin option greeting_typing must be true or false.");
  return {
    serviceUrl: parseServiceUrl(url),
    clientVersion: version,
    greetingTyping: typing,
    memoryStyleBudget: budget(raw, "memory_style_budget"),
    memoryProjectBudget: budget(raw, "memory_project_budget"),
  };
}
