import { expect, test } from "bun:test";
import { parseSse } from "../src/measure/sse";

function streamOf(parts: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(enc.encode(p));
      c.close();
    },
  });
}

async function collect(parts: string[]): Promise<string[]> {
  const out: string[] = [];
  for await (const e of parseSse(streamOf(parts))) out.push(e.data);
  return out;
}

test("joins an event split across reads", async () => {
  expect(await collect(["da", 'ta: {"a":1}\n\n'])).toEqual(['{"a":1}']);
});

test("yields two events from one read and accepts CRLF", async () => {
  expect(await collect(["data: 1\r\n\r\ndata: 2\r\n\r\n"])).toEqual(["1", "2"]);
});

test("accepts a CRLF split between reads and bare CR", async () => {
  expect(await collect(["data: 1\r", "\n\r", "\ndata: 2\r\r"])).toEqual(["1", "2"]);
  // A CRLF split across reads is one line ending, not two, so this is one event.
  expect(await collect(["data: 1\r", "\ndata: 2\r\n\r\n"])).toEqual(["1\n2"]);
});

test("ignores comment lines", async () => {
  expect(await collect([": keep-alive\n\n"])).toEqual([]);
  expect(await collect([": keep-alive\ndata: x\n\n"])).toEqual(["x"]);
});

test("joins multi-line data and accepts data without a space", async () => {
  expect(await collect(["data:a\ndata: b\nevent: y\n\n"])).toEqual(["a\nb"]);
});

test("decodes a multi-byte character split across reads", async () => {
  const bytes = new TextEncoder().encode("data: é\n\n");
  const s = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.slice(0, 7));
      c.enqueue(bytes.slice(7));
      c.close();
    },
  });
  const out: string[] = [];
  for await (const e of parseSse(s)) out.push(e.data);
  expect(out).toEqual(["é"]);
});

test("discards an unterminated trailing event", async () => {
  expect(await collect(["data: 1\n\ndata: 2\n"])).toEqual(["1"]);
});
