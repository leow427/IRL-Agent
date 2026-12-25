export type RequestClass = "instruction" | "automatic";

/**
 * PA-66 and PA-409: a `prompt` event in a root session without `metadata.automation` is remembered, and once OpenCode
 * delivers that prompt to the agent, the session is marked. Its next `primary` request is an instruction that clears the
 * mark. Every other request is automatic (F-5), except OpenCode's retry of a request, which counts as that request did
 * (PA-404).
 */
export function createClassifier(isRootSession: (sessionID: string) => Promise<boolean>) {
  /** The session of each prompt that OpenCode has not delivered yet, by the prompt's message ID. */
  const undelivered = new Map<string, string>();
  const marked = new Set<string>();
  /** What each session's last `primary` request counts as. */
  const last = new Map<string, RequestClass>();
  /** The sessions whose next `primary` request is a retry of the last one. */
  const retrying = new Set<string>();
  return {
    async onPrompt(e: { sessionID: string; messageID: string; metadata?: Record<string, unknown> }): Promise<void> {
      if (e.metadata?.automation !== undefined) return;
      // A session that cannot be read is treated as a subagent's, so its request never joins the queue.
      if (await isRootSession(e.sessionID).catch(() => false)) undelivered.set(e.messageID, e.sessionID);
    },
    /** A message has reached the agent. Only the first call for a prompt marks its session, so a later one leaves nothing. */
    delivered(messageID: string): void {
      const sessionID = undelivered.get(messageID);
      if (sessionID !== undefined && undelivered.delete(messageID)) marked.add(sessionID);
    },
    /** Another model works on the session's prompt now, so no IRL request is that prompt's (S-27). */
    answeredElsewhere: (sessionID: string) => void marked.delete(sessionID),
    /** The person took a waiting prompt back. */
    cancelled: (messageID: string) => void undelivered.delete(messageID),
    classify({ sessionID, kind }: { sessionID: string; kind: "primary" | "compaction" | "title" | "generate" }): RequestClass {
      if (kind !== "primary") return "automatic";
      // A retry leaves the mark of a prompt sent meanwhile to that prompt's own request.
      if (retrying.delete(sessionID)) return last.get(sessionID) ?? "automatic";
      const found = marked.delete(sessionID) ? "instruction" : "automatic";
      last.set(sessionID, found);
      return found;
    },
    /** Changes what a retry of the session's last request counts as. */
    retryAs: (sessionID: string, kind: RequestClass) => void last.set(sessionID, kind),
    /** OpenCode will send the session's last request again. */
    retrying: (sessionID: string) => void retrying.add(sessionID),
    /** The session's run ended, so no retry follows. */
    ended: (sessionID: string) => void retrying.delete(sessionID),
  };
}
