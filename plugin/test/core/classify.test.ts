import { expect, test } from "bun:test";
import { createClassifier } from "../../src/core/classify";

/** Sessions `root` and `other` have no parent, and `child` is a subagent's session. */
const classifier = () => createClassifier(async (sessionID) => sessionID !== "child");

test("PA-66: a typed prompt marks the next primary request of a root session as an instruction", async () => {
  const c = classifier();
  await c.onPrompt({ sessionID: "root" });
  // Another session's request does not use the mark.
  expect(c.classify({ sessionID: "other", kind: "primary" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("instruction");
  // The mark is used once: the agent's next step is automatic.
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
  await c.onPrompt({ sessionID: "root", metadata: {} });
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("instruction");
});

test("a tool follow-up, a subagent prompt, a synthetic message, a title, a compaction and an automation are automatic", async () => {
  const c = classifier();
  // A subagent's prompt fires the hook in its child session (F-5).
  await c.onPrompt({ sessionID: "child" });
  expect(c.classify({ sessionID: "child", kind: "primary" })).toBe("automatic");
  // A subagent's result returned to the parent arrives with no prompt event.
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
  // An automation's prompt carries metadata.automation.
  await c.onPrompt({ sessionID: "root", metadata: { automation: { id: "nightly" } } });
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
  // A title or a compaction does not use the mark, which stays for the primary request.
  await c.onPrompt({ sessionID: "root" });
  expect(c.classify({ sessionID: "root", kind: "title" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "compaction" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "generate" })).toBe("automatic");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("instruction");
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
});

test("a session that cannot be read is not a root session", async () => {
  const c = createClassifier(() => Promise.reject(new Error("Session not found")));
  await c.onPrompt({ sessionID: "root" });
  expect(c.classify({ sessionID: "root", kind: "primary" })).toBe("automatic");
});
