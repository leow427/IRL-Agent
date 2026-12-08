type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const parses = (json: string) => {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
};

interface ToolCall {
  id?: string;
  type?: string;
  name: string;
  args: string;
}

interface Choice {
  finishReason: unknown;
  content: string;
  reasoning: string;
  tools: Map<number, ToolCall>;
}

/**
 * Builds the non-streamed chat completion a plain client asked for from the engine's streamed chunks (the engine is always
 * asked to stream). D-07: the text lives only in this object, for one response, and is never logged or stored.
 */
export function createCompletionAssembler() {
  const head: { id?: unknown; created?: unknown; model?: unknown } = {};
  const choices = new Map<number, Choice>();
  let usage: Obj | undefined;

  return {
    push(event: object): void {
      const e = event as Obj;
      for (const k of ["id", "created", "model"] as const) if (head[k] === undefined && e[k] !== undefined) head[k] = e[k];
      if (isObj(e.usage)) usage = e.usage;
      if (!Array.isArray(e.choices)) return;
      for (const c of e.choices) {
        if (!isObj(c)) continue;
        const index = typeof c.index === "number" ? c.index : 0;
        let choice = choices.get(index);
        if (!choice) choices.set(index, (choice = { finishReason: null, content: "", reasoning: "", tools: new Map() }));
        if (c.finish_reason != null) choice.finishReason = c.finish_reason;
        if (!isObj(c.delta)) continue;
        const d = c.delta;
        choice.content += str(d.content);
        choice.reasoning += str(d.reasoning_content);
        if (!Array.isArray(d.tool_calls)) continue;
        d.tool_calls.forEach((t: unknown, pos: number) => {
          if (!isObj(t)) return;
          const ti = typeof t.index === "number" ? t.index : pos;
          let call = choice.tools.get(ti);
          if (!call) choice.tools.set(ti, (call = { name: "", args: "" }));
          if (typeof t.id === "string") call.id = t.id;
          if (typeof t.type === "string") call.type = t.type;
          const f = isObj(t.function) ? t.function : {};
          call.name += str(f.name);
          call.args += str(f.arguments);
        });
      }
    },

    result() {
      const byIndex = <T>(m: Map<number, T>) => [...m].sort(([a], [b]) => a - b).map(([i, v]) => [i, v] as const);
      const message = (c: Choice) => {
        // As Strata's own plain collector does: unless the model finished on tool calls, a call whose arguments are not
        // complete JSON was cut off by the output cap and is dropped.
        const calls = byIndex(c.tools)
          .map(([, t]) => t)
          .filter((t) => c.finishReason === "tool_calls" || parses(t.args))
          .map((t) => ({ id: t.id, type: t.type ?? "function", function: { name: t.name, arguments: t.args } }));
        return {
          role: "assistant",
          content: c.content === "" && calls.length > 0 ? null : c.content,
          ...(c.reasoning ? { reasoning_content: c.reasoning } : {}),
          ...(calls.length > 0 ? { tool_calls: calls } : {}),
        };
      };
      return {
        id: head.id,
        object: "chat.completion",
        created: head.created,
        model: head.model,
        choices: byIndex(choices).map(([index, c]) => ({
          index,
          finish_reason: c.finishReason,
          message: message(c),
        })),
        ...(usage ? { usage } : {}),
      };
    },
  };
}
