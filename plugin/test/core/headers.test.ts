import { expect, test } from "bun:test";
import { irlHeaders } from "../../src/core/headers";

/** What OpenCode v2.5.1 sends, a subagent's parent session, and a header no release has yet. */
const SENT = new Headers({
  "content-type": "application/json",
  accept: "*/*",
  "user-agent": "opencode/latest/2.5.1/cli",
  "x-opencode-client": "cli",
  "x-opencode-project": "project",
  "x-opencode-session": "ses_1",
  "x-opencode-session-id": "ses_1",
  "x-session-id": "ses_1",
  "x-session-affinity": "ses_1",
  "x-parent-session-id": "ses_0",
  traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
  tracestate: "vendor=1",
  b3: "80f198ee56343ba864fe8b2a57d3eff7-e457b5a2e4d86bd1-1",
  authorization: "Bearer from-opencode",
  "x-of-a-later-release": "laptop-1",
});

test("PA-458: an IRL request carries the content type and the headers the service reads, and nothing else", () => {
  expect(Object.fromEntries(irlHeaders(SENT, { key: "irld_key", clientVersion: "0.3.0", projectId: 7 }))).toEqual({
    authorization: "Bearer irld_key",
    "content-type": "application/json",
    "x-irl-client-version": "0.3.0",
    "x-irl-project": "7",
  });
});

test("no project header is set when the folder has no project", () => {
  expect(irlHeaders(SENT, { key: "irld_key", clientVersion: "0.3.0", projectId: null }).has("x-irl-project")).toBe(false);
});
