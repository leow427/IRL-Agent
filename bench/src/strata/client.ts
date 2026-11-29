import { ErrorEnvelope, type ChatCompletionRequest } from "@irl/shared";

/** A non-2xx reply from upstream. The message names the status and the envelope's code, never the body text. */
export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`upstream returned HTTP ${status}${code ? ` (${code})` : ""}`);
    this.name = "UpstreamError";
  }
}

export interface StrataClient {
  baseUrl: string;
  chat(req: ChatCompletionRequest, signal?: AbortSignal): Promise<Response>;
  modelId(): Promise<string>;
  /** `signal` bounds the read; without one it times out after GET_TIMEOUT_MS. */
  activeRequests(signal?: AbortSignal): Promise<number>;
  health(): Promise<boolean>;
}

/** How long a GET to upstream may take when the caller gives no signal. */
export const GET_TIMEOUT_MS = 10_000;

async function upstreamError(res: Response): Promise<UpstreamError> {
  let code: string | null = null;
  try {
    const parsed = ErrorEnvelope.safeParse(JSON.parse(await res.text()));
    if (parsed.success) code = parsed.data.error.code;
  } catch {
    // Not JSON: the status alone is reported.
  }
  return new UpstreamError(res.status, code);
}

export function createStrataClient(opts: { baseUrl: string; apiKey: string | null; fetch?: typeof fetch }): StrataClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const headers = (extra: Record<string, string> = {}): Record<string, string> =>
    opts.apiKey === null ? extra : { ...extra, authorization: `Bearer ${opts.apiKey}` };

  async function getJson(path: string, signal = AbortSignal.timeout(GET_TIMEOUT_MS)): Promise<unknown> {
    const res = await doFetch(`${baseUrl}${path}`, { headers: headers(), signal });
    if (!res.ok) throw await upstreamError(res);
    try {
      return await res.json();
    } catch (e) {
      // The parser's message quotes the body, so it is replaced; other errors (a timeout) carry no body.
      if (e instanceof SyntaxError) throw new Error(`upstream sent a non-JSON reply to GET ${path}`);
      throw e;
    }
  }

  return {
    baseUrl,
    async chat(req, signal) {
      const res = await doFetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify(req),
        signal,
      });
      if (!res.ok) throw await upstreamError(res);
      return res;
    },
    async modelId() {
      const body = (await getJson("/v1/models")) as { data?: { id?: unknown }[] } | null;
      const id = body?.data?.[0]?.id;
      if (typeof id !== "string") throw new Error("upstream listed no model in GET /v1/models");
      return id;
    },
    async activeRequests(signal) {
      const body = (await getJson("/v1/telemetry", signal)) as { work?: { active?: unknown } } | null;
      const active = body?.work?.active;
      if (typeof active !== "number") throw new Error("upstream telemetry has no work.active count");
      return active;
    },
    async health() {
      try {
        return (await doFetch(`${baseUrl}/health`, { headers: headers(), signal: AbortSignal.timeout(GET_TIMEOUT_MS) })).ok;
      } catch {
        return false;
      }
    },
  };
}
