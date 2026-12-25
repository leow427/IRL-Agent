export interface MeterResult {
  firstTokenAt: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

export interface SseMeter {
  push(chunk: Uint8Array, at: number): void;
  /** Call it when the stream has ended: reads a last line that no newline follows. */
  end(at: number): void;
  result(): MeterResult;
  /** True once the engine reported an error in the stream. Only the flag is kept, never the message (D-07). */
  failed(): boolean;
  /** True once the stream carried a finish reason or [DONE]. One that ends with neither was cut off (PA-449). */
  complete(): boolean;
}

/** A longer line is dropped unread, so a stream without newlines cannot grow the buffer. */
export const MAX_SSE_LINE_BYTES = 1_048_576;

const count = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);

const usageOf = (body: unknown): { promptTokens: number | null; completionTokens: number | null } | null => {
  const usage = (body as { usage?: unknown } | null)?.usage;
  if (typeof usage !== "object" || usage === null) return null;
  const u = usage as { prompt_tokens?: unknown; completion_tokens?: unknown };
  return { promptTokens: count(u.prompt_tokens), completionTokens: count(u.completion_tokens) };
};

/** Usage counts from a plain reply. */
export function meterJsonBody(body: unknown): { promptTokens: number | null; completionTokens: number | null } {
  return usageOf(body) ?? { promptTokens: null, completionTokens: null };
}

const nonEmpty = (v: unknown) => (typeof v === "string" ? v.length > 0 : Array.isArray(v) && v.length > 0);

/**
 * Reads usage, the first token time and whether the engine reported an error or the end of the reply, from an SSE
 * reply as it passes. D-07: it keeps only the current partial line, three numbers and two flags; each parsed event is
 * inspected and dropped, never stored. onEvent, if given, sees each event object (the plain-reply assembler).
 */
export function createSseMeter(onEvent?: (event: object) => void): SseMeter {
  const r: MeterResult = { firstTokenAt: null, promptTokens: null, completionTokens: null };
  const decoder = new TextDecoder();
  let partial: Uint8Array[] = [];
  let partialBytes = 0;
  let skipping = false;
  let failed = false;
  let complete = false;

  const line = (bytes: Uint8Array, at: number) => {
    let text = decoder.decode(bytes);
    if (text.endsWith("\r")) text = text.slice(0, -1);
    // Strata's _chat_failed sends a data event with a top-level error; the other two forms are SSE-level signals.
    if (/^event: ?error$/.test(text) || text.startsWith("error:")) failed = true;
    if (!text.startsWith("data:")) return;
    const payload = text.slice(text.startsWith("data: ") ? 6 : 5);
    if (payload.trim() === "[DONE]") {
      complete = true;
      return;
    }
    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      return;
    }
    if (typeof event !== "object" || event === null) return;
    if ((event as { error?: unknown }).error != null) failed = true;
    onEvent?.(event);
    const usage = usageOf(event);
    if (usage) Object.assign(r, usage);
    const choices = (event as { choices?: unknown }).choices;
    if (Array.isArray(choices) && choices.some((c: { finish_reason?: unknown } | null) => nonEmpty(c?.finish_reason))) complete = true;
    if (r.firstTokenAt === null) {
      const started =
        Array.isArray(choices) &&
        choices.some((c: { delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown } } | null) => {
          const d = c?.delta;
          return !!d && (nonEmpty(d.content) || nonEmpty(d.reasoning_content) || nonEmpty(d.tool_calls));
        });
      if (started) r.firstTokenAt = at;
    }
  };

  return {
    push(chunk, at) {
      let start = 0;
      for (let nl = chunk.indexOf(0x0a); nl !== -1; nl = chunk.indexOf(0x0a, start)) {
        const piece = chunk.subarray(start, nl);
        start = nl + 1;
        if (skipping || partialBytes + piece.length > MAX_SSE_LINE_BYTES) {
          skipping = false;
          // A plain reply is built from the events, so one that lost an event has failed.
          if (onEvent) failed = true;
        } else {
          line(partial.length === 0 ? piece : Buffer.concat([...partial, piece]), at);
        }
        partial = [];
        partialBytes = 0;
      }
      if (skipping || start === chunk.length) return;
      const rest = chunk.subarray(start);
      if (partialBytes + rest.length > MAX_SSE_LINE_BYTES) {
        partial = [];
        partialBytes = 0;
        skipping = true;
        if (onEvent) failed = true;
      } else {
        // A copy: the caller passes the same chunk on to the client.
        partial.push(rest.slice());
        partialBytes += rest.length;
      }
    },
    end(at) {
      if (partial.length > 0) line(Buffer.concat(partial), at);
      partial = [];
      partialBytes = 0;
    },
    result: () => ({ ...r }),
    failed: () => failed,
    complete: () => complete,
  };
}
