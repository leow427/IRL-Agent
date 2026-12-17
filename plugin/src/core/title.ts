import type { Plugin } from "@opencode/plugin";

const MAX = 50;

/** PA-77: the first line of the person's prompt in the first user message, spaces collapsed, cut to 50 characters, or `IRL session`. */
export function titleFor(messages: readonly Plugin.SessionRequestMessage[]): string {
  const first = messages.find((m) => m.role === "user");
  const text = (first?.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join("\n");
  // v2.5.1's title request frames the prompt: in a <message> block, or after "Original request:" when regenerating.
  const prompt = /<message>([\s\S]*?)<\/message>/.exec(text)?.[1] ?? /Original request:([\s\S]*?)(?:<\/conversation>|$)/.exec(text)?.[1] ?? text;
  const line = (prompt.trim().split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
  return line.slice(0, MAX).trim() || "IRL session";
}
