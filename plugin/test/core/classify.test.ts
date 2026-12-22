import { expect, test } from "bun:test";
import { createClassifier } from "../../src/core/classify";

/** Sessions `root` and `other` have no parent, and `child` is a subagent's session. */
function classifier() {
  const c = createClassifier(async (sessionID) => sessionID !== "child");
  let n = 0;
  /** A prompt that reaches the agent at once. */
  const prompt = async (e: { sessionID: string; metadata?: Record<string, unknown> }) => {
    const messageID = `msg_${++n}`;
    await c.onPrompt({ ...e, messageID });
    c.delivered(messageID);
  };
  return { ...c, prompt };
}

test("PA-66: a typed prompt marks the next primary request of a root session as an instruction", async () => {
  const c = classifier();
  await c.prompt({ sessionID: "root" });
  // Another session's request does not use the mark.
  expect(c.classify({ sessionID: "other", kind: "primary" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("instruction");
  // The mark is used once: the agent's next step is automatic.
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
  await c.prompt({ sessionID: "root", metadata: {} });
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("instruction");
});

test("a tool follow-up, a subagent prompt, a synthetic message, a title, a compaction and an automation are automatic", async () => {
  const c = classifier();
  // A subagent's prompt fires the hook in its child session (F-5).
  await c.prompt({ sessionID: "child" });
  expect(c.classify({ sessionID: "child", kind: "primary" })).toBe("automatic");
  // A subagent's result returned to the parent arrives with no prompt event.
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
  // An automation's prompt carries metadata.automation.
  await c.prompt({ sessionID: "root", metadata: { automation: { id: "nightly" } } });
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
  // A title or a compaction does not use the mark, which stays for the primary request.
  await c.prompt({ sessionID: "root" });
  expect(c.classify({ sessionID: "root", kind: "title" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "compaction" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "generate" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("instruction");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
});

test("PA-409: a prompt that waits in OpenCode's queue counts from its delivery on", async () => {
  const c = classifier();
  const primary = () => c.classify({ sessionID: "root", kind: "primary" });
  await c.onPrompt({ sessionID: "root", messageID: "one" });
  await c.onPrompt({ sessionID: "root", messageID: "two" });
  // The agent's own requests, until the prompt reaches it.
  expect(primary()).toBe("automatic");
  c.delivered("one");
  expect([primary(), primary()]).toEqual(["instruction", "automatic"]);
  // Told twice, by the hook and later by the event, it still counts once.
  c.delivered("one");
  expect(primary()).toBe("automatic");
  // Delivered together with another, both have the same request.
  await c.onPrompt({ sessionID: "root", messageID: "three" });
  c.delivered("two");
  c.delivered("three");
  expect([primary(), primary()]).toEqual(["instruction", "automatic"]);
  // Taken back.
  await c.onPrompt({ sessionID: "root", messageID: "four" });
  c.cancelled("four");
  c.delivered("four");
  expect(primary()).toBe("automatic");
});

test("PA-404: OpenCode's retry counts as the request it repeats", async () => {
  const c = classifier();
  const primary = (sessionID = "root") => c.classify({ sessionID, kind: "primary" });
  await c.prompt({ sessionID: "root" });
  expect(primary()).toBe("instruction");
  // Neither another kind of request nor another session uses the retry.
  c.retrying("root");
  expect(c.classify({ sessionID: "root", kind: "compaction" })).toBe("automatic");
  expect(primary("other")).toBe("automatic");
  expect([primary(), primary()]).toEqual(["instruction", "automatic"]);
  // A prompt sent while OpenCode waits to retry has its own request, after the retry.
  c.retrying("root");
  await c.prompt({ sessionID: "root" });
  expect([primary(), primary()]).toEqual(["automatic", "instruction"]);
  c.retrying("root");
  await c.prompt({ sessionID: "root" });
  expect([primary(), primary(), primary()]).toEqual(["instruction", "instruction", "automatic"]);
  // Rejoined, then cut by the end of the turn.
  c.retryAs("root", "instruction");
  c.retrying("root");
  expect(primary()).toBe("instruction");
  c.retryAs("root", "automatic");
  c.retrying("root");
  expect(primary()).toBe("automatic");
});

test("PA-404: a retry that OpenCode gave up, or the person stopped, leaves nothing to a later request", async () => {
  const c = classifier();
  const primary = () => c.classify({ sessionID: "root", kind: "primary" });
  await c.prompt({ sessionID: "root" });
  expect(primary()).toBe("instruction");
  c.retrying("root");
  c.ended("root");
  expect(primary()).toBe("automatic");
  // A prompt that waits for its turn while the run ends keeps its mark.
  await c.prompt({ sessionID: "root" });
  c.retrying("root");
  c.ended("root");
  expect(primary()).toBe("instruction");
});

test("a session that cannot be read is not a root session", async () => {
  const c = createClassifier(() => Promise.reject(new Error("Session not found")));
  await c.onPrompt({ sessionID: "root", messageID: "msg_1" });
  c.delivered("msg_1");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
});
