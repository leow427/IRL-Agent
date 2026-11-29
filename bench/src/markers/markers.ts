import { createHmac } from "node:crypto";
import type { ChatCompletionRequest } from "@irl/shared";
import { systemClock, type Clock } from "../measure/clock";
import { measureChatStream } from "../measure/stream";
import { buildConversation, freshNonce } from "../probes/conversation";
import { UpstreamError, type StrataClient } from "../strata/client";

/** "IRLMK" and the first 20 uppercase hex characters of HMAC-SHA256(seed, index). Derived on demand, never stored. */
export function markerFor(seed: string, index: number): string {
  return `IRLMK${createHmac("sha256", seed).update(String(index)).digest("hex").slice(0, 20).toUpperCase()}`;
}

/**
 * First 8 hex characters of HMAC-SHA256(seed, "seed-check"), printed so the owner can compare the seed typed with the
 * one on paper. Markers use String(index) as the message, so the check can never equal a marker's derivation.
 */
export function seedCheck(seed: string): string {
  return createHmac("sha256", seed).update("seed-check").digest("hex").slice(0, 8);
}

export function markerPatterns(marker: string): { utf8: Uint8Array; utf16le: Uint8Array } {
  return { utf8: new Uint8Array(Buffer.from(marker, "utf8")), utf16le: new Uint8Array(Buffer.from(marker, "utf16le")) };
}

export type MarkerPath = "plain" | "stream" | "stream-aborted" | "plain-aborted" | "long";

const PATHS: MarkerPath[] = ["plain", "stream", "stream-aborted", "plain-aborted", "long"];

export interface MarkerSendResult {
  sent: { index: number; path: MarkerPath; status: number | null }[];
}

/** About 20,000 tokens at four characters per token: enough to reach the conversation cache. */
const LONG_CHARS = 80_000;
const MAX_TOKENS = 256;
/** plain-aborted keeps the engine generating for several seconds (at about 100 tokens per second), so the abort lands mid-generation. */
const ABORT_MAX_TOKENS = 2048;
/** How long each wait on the active count may last, and how often it is read. */
const ACTIVE_WAIT_MS = 10_000;
const ACTIVE_POLL_MS = 25;

type Timing = { clock: Clock; sleep: (ms: number) => Promise<void> };

/** Polls the active count until `done` holds (true), or `stop` returns true or ACTIVE_WAIT_MS passes (false). A failed read is retried. */
async function waitForActive(client: StrataClient, t: Timing, done: (active: number) => boolean, stop: () => boolean): Promise<boolean> {
  const deadline = t.clock.now() + ACTIVE_WAIT_MS;
  for (;;) {
    if (stop()) return false;
    const active = await client.activeRequests(AbortSignal.timeout(Math.max(1, deadline - t.clock.now()))).catch(() => null);
    if (stop()) return false;
    if (active !== null && done(active)) return true;
    if (t.clock.now() >= deadline) return false;
    await t.sleep(ACTIVE_POLL_MS);
  }
}

/** How a plain-aborted request ended: "clean" when our abort cancelled our own running request, otherwise why not. Fixed text only. */
export type PlainAbortOutcome =
  | "clean"
  | "not sent: upstream never idle"
  | "no activity seen"
  | "reply completed before the abort"
  | "request failed before any activity";

/**
 * A plain request aborted while upstream is generating: a plain reply arrives only when generation ends, so the
 * abort waits for the active count instead of a first chunk. A reply or failure that came first is recorded as it is.
 */
async function sendPlainAborted(client: StrataClient, t: Timing, model: string, marker: string): Promise<{ status: number | null; outcome: PlainAbortOutcome }> {
  // Activity only counts as ours when upstream was idle before we sent; an earlier request still running (and ours
  // queued behind it) must never pass for a clean abort. Without idle, nothing is sent.
  if (!(await waitForActive(client, t, (n) => n === 0, () => false))) return { status: null, outcome: "not sent: upstream never idle" };
  const ac = new AbortController();
  let settled = false;
  const reply = client
    .chat({ model, messages: [{ role: "user", content: `Reference ${marker}. Write the whole numbers from 1 to 5000, separated by spaces.` }], max_tokens: ABORT_MAX_TOKENS, stream: false }, ac.signal)
    .then(
      async (res) => {
        await res.arrayBuffer();
        return res.status;
      },
      (e) => (e instanceof UpstreamError ? e.status : null),
    )
    .catch(() => null)
    .finally(() => {
      settled = true;
    });
  if (!(await waitForActive(client, t, (n) => n >= 1, () => settled))) {
    if (settled) {
      const status = await reply;
      return { status, outcome: status === 200 ? "reply completed before the abort" : "request failed before any activity" };
    }
    // No activity seen in time: stop the request rather than wait out a long generation. Never clean.
    ac.abort();
    return { status: await reply, outcome: "no activity seen" };
  }
  ac.abort();
  const status = await reply;
  // Not null: the reply was complete before the abort landed.
  return { status, outcome: status === null ? "clean" : "reply completed before the abort" };
}

/** Sends one marker down one path and returns the HTTP status, or null when upstream could not be reached. */
async function sendOne(client: StrataClient, model: string, marker: string, path: Exclude<MarkerPath, "plain-aborted">): Promise<number | null> {
  const messages =
    path === "long"
      ? buildConversation({ seed: 1, nonce: freshNonce(), codeWord: marker, approxChars: LONG_CHARS })
      : [{ role: "user" as const, content: `Repeat this reference ten times, separated by spaces: ${marker}` }];
  const stream = path !== "plain";
  const req: ChatCompletionRequest = { model, messages, max_tokens: MAX_TOKENS, stream };
  const ac = new AbortController();
  let res: Response;
  try {
    res = await client.chat(req, ac.signal);
  } catch (e) {
    return e instanceof UpstreamError ? e.status : null;
  }
  try {
    if (path === "stream-aborted") {
      // Close the connection after the first chunk.
      await res.body?.getReader().read();
    } else if (stream && res.body) {
      await measureChatStream(res.body, systemClock, systemClock.now());
    } else {
      await res.arrayBuffer();
    }
  } catch {
    // The reply broke off (upstream killed mid-reply); the request was still received.
  } finally {
    ac.abort();
  }
  return res.status;
}

/**
 * Sends `perPath` markers down each path, numbered from `firstIndex` in path order. The result holds indices only.
 * `onPlainAborted` reports how each plain-aborted request ended, so a clean abort can be told from a marker never sent;
 * both record a null status.
 */
export async function sendMarkers(
  client: StrataClient,
  opts: { seed: string; perPath: number; firstIndex?: number; onPlainAborted?: (index: number, outcome: PlainAbortOutcome) => void; clock?: Clock; sleep?: (ms: number) => Promise<void> },
): Promise<MarkerSendResult> {
  const timing: Timing = { clock: opts.clock ?? systemClock, sleep: opts.sleep ?? ((ms) => Bun.sleep(ms)) };
  const model = await client.modelId();
  const sent: MarkerSendResult["sent"] = [];
  let index = opts.firstIndex ?? 0;
  for (const path of PATHS) {
    for (let i = 0; i < opts.perPath; i++, index++) {
      const marker = markerFor(opts.seed, index);
      if (path === "plain-aborted") {
        const { status, outcome } = await sendPlainAborted(client, timing, model, marker);
        opts.onPlainAborted?.(index, outcome);
        sent.push({ index, path, status });
      } else {
        sent.push({ index, path, status: await sendOne(client, model, marker, path) });
      }
    }
  }
  return { sent };
}
