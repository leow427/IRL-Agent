/**
 * Reads a server-sent event stream into whole events. `onActivity` runs once per frame, comment-only frames (the
 * service's pings) included, so a caller can tell a quiet stream from a dead one. Lines may end in `\n` or `\r\n`.
 */
export async function* parseSse(body: ReadableStream<Uint8Array>, onActivity: () => void): AsyncIterable<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      // A `\r` at the end of one chunk joins the `\n` that starts the next before this replace sees it.
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        onActivity();
        let event = "message";
        const data: string[] = [];
        for (const line of frame.split("\n")) {
          if (line === "" || line.startsWith(":")) continue;
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "event") event = value;
          else if (field === "data") data.push(value);
        }
        if (data.length > 0) yield { event, data: data.join("\n") };
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
