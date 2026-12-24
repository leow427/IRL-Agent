import type { ChatCompletionRequest } from "@irl/shared";

/**
 * The body sent to the engine: the parsed (allowlisted) fields only, the configured model, and an output cap that no
 * request can lift. Basalt, like Strata before it, reads max_tokens of -1 or 0 as no cap (Review Focus 3).
 */
export function buildUpstreamBody(
  req: ChatCompletionRequest,
  opts: { upstreamModel: string; maxOutputTokens: number; requestStreamUsage: boolean },
): Record<string, unknown> {
  const { max_completion_tokens, max_tokens, ...rest } = req;
  const asked = [max_tokens, max_completion_tokens].filter((v): v is number => v !== undefined && v > 0);
  // Always streamed upstream (owner decision), so a hang shows as silence within the stall timeout; plain replies are assembled.
  const body: Record<string, unknown> = { ...rest, model: opts.upstreamModel, max_tokens: Math.min(opts.maxOutputTokens, ...asked), stream: true };
  if (opts.requestStreamUsage) body.stream_options = { ...req.stream_options, include_usage: true };
  return body;
}
