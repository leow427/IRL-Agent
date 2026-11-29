/**
 * Yields the `data` of each complete server-sent event. Comment lines and other fields are ignored,
 * line endings may be LF, CRLF or CR, and an event cut off by the end of the stream is discarded.
 * Reads only when the consumer asks, so a caller's clock reading reflects when the bytes arrived.
 */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      for (;;) {
        const m = /\r\n|\r|\n/.exec(buf);
        // A CR at the end of the buffer may be the first half of a CRLF split across reads.
        if (!m || (m[0] === "\r" && m.index === buf.length - 1 && !done)) break;
        const line = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        if (line === "") {
          if (data.length > 0) yield { data: data.join("\n") };
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
        }
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}
