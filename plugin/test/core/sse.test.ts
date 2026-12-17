import { expect, test } from "bun:test";
import { parseSse } from "../../src/core/sse";

function body(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

test("events split across chunks and comment pings parse into whole events", async () => {
  let activity = 0;
  const events: Array<{ event: string; data: string }> = [];
  const chunks = [": ping\n", "\nevent: sta", 'tus\ndata: {"a":', "1}\n\n: ping\n\n", "event: offer\r\ndata: one\r\ndata: two\r\n\r\n", "data: x\n\n"];
  for await (const e of parseSse(body(chunks), () => void activity++)) events.push(e);
  expect(events).toEqual([
    { event: "status", data: '{"a":1}' },
    { event: "offer", data: "one\ntwo" },
    { event: "message", data: "x" },
  ]);
  // Five frames: two pings and three events.
  expect(activity).toBe(5);
});
