import { expect, test } from "bun:test";
import { rewriteHeaders } from "../../src/core/headers";

const IDENTIFYING = {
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
};

test("PA-64: identifying headers are removed and the IRL headers set", () => {
  const h = new Headers({ ...IDENTIFYING, "content-type": "application/json", accept: "text/event-stream" });
  rewriteHeaders(h, { key: "irld_key", clientVersion: "0.3.0", projectId: 7 });
  expect(Object.fromEntries(h)).toEqual({
    accept: "text/event-stream",
    authorization: "Bearer irld_key",
    "content-type": "application/json",
    "x-irl-client-version": "0.3.0",
    "x-irl-project": "7",
  });
});

test("no project header is set when the folder has no project", () => {
  const h = new Headers(IDENTIFYING);
  rewriteHeaders(h, { key: "irld_key", clientVersion: "0.3.0", projectId: null });
  expect(Object.fromEntries(h)).toEqual({ authorization: "Bearer irld_key", "x-irl-client-version": "0.3.0" });
});
