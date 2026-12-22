import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { sharingOf, type ServiceContext } from "../../context";
import type { StreamMessage } from "../../scheduler/stream-hub";
import type { AppEnv } from "../app";

/** Frames a client has not yet read; past this the stream is closed rather than held in memory. */
export const MAX_UNREAD_FRAMES = 256;

/** Section 8.3: GET /api/client/events. checkClientVersion and requireDevice run group-wide (app.ts). */
export function registerEvents(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/api/client/events", (c) => {
    // Hono answers HEAD with this handler and drops the body, so a stream opened here would never end.
    if (c.req.method === "HEAD") return c.body(null, 200, { "Content-Type": "text/event-stream" });
    const { user, device } = c.var;
    return streamSSE(c, (stream) => {
      let unread = 0;
      // Written without waiting, in order: a slow client never holds up the hub. A throw closes this stream only.
      const send = (e: StreamMessage) => {
        if (unread >= MAX_UNREAD_FRAMES) throw new Error("stream backlog");
        unread++;
        const frame = "ping" in e ? ": ping\n\n" : `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
        void stream.write(frame).then(() => void unread--);
      };
      // Settles when the hub closes the stream or the client goes away; streamSSE then closes it.
      return new Promise<void>((resolve) => {
        const unregister = sharingOf(ctx).hub.open(user.id, device.id, send, resolve);
        stream.onAbort(() => {
          unregister();
          resolve();
        });
      });
    });
  });
}
