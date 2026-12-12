export type RequestClass = "instruction" | "automatic";

/**
 * PA-66: a `prompt` event in a root session without `metadata.automation` marks the session, and its next `primary`
 * request is an instruction that clears the mark. Every other request is automatic (F-5).
 */
export function createClassifier(isRootSession: (sessionID: string) => Promise<boolean>) {
  const marked = new Set<string>();
  return {
    async onPrompt(e: { sessionID: string; metadata?: Record<string, unknown> }): Promise<void> {
      if (e.metadata?.automation !== undefined) return;
      // A session that cannot be read is treated as a subagent's, so its request never joins the queue.
      if (await isRootSession(e.sessionID).catch(() => false)) marked.add(e.sessionID);
    },
    classify(e: { sessionID: string; kind: "primary" | "compaction" | "title" | "generate" }): RequestClass {
      return e.kind === "primary" && marked.delete(e.sessionID) ? "instruction" : "automatic";
    },
  };
}
