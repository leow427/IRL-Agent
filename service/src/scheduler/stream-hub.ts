import type { StatusResponse, StreamEvent } from "@irl/shared";
import type { TimerId } from "../clock";
import type { ServiceContext } from "../context";
import { getDevice, pendingDeviceNotices, toDeviceInfo } from "../identity/devices";
import { getUser } from "../identity/users";
import type { Scheduler } from "./scheduler";
import { buildStatus } from "./status";

export const STREAM_PING_MS = 15_000; // PA-40
export const MAX_STREAMS_PER_DEVICE = 32; // PA-403: one per folder open in each window

export type StreamMessage = StreamEvent | { ping: true };

export interface StreamHub {
  /**
   * Registers a stream and sends its status snapshot. `close` is called when the hub ends the stream; the returned
   * function unregisters it when the client goes away. A `send` that throws ends that stream only.
   */
  open(userId: number, deviceId: number, send: (e: StreamMessage) => void, close: () => void): () => void;
  /** Run at each heartbeat: queue contact (PA-39), new-device notices, and closing streams of removed devices or accounts. */
  tick(): void;
  count(): number;
  /** Ends every stream at service stop, with no contact written and no reconcile. */
  closeAll(): void;
}

interface Conn {
  userId: number;
  deviceId: number;
  send: (e: StreamMessage) => void;
  close: () => void;
  ping: TimerId | null;
  /** Devices this connection has sent a notice for. */
  noticed: Set<number>;
}

/** Section 8.3: the open event streams, fed by the scheduler's `changed` and `notify` events. */
export function createStreamHub(ctx: ServiceContext, scheduler: Scheduler): StreamHub {
  const { db, clock, log } = ctx;
  // In opening order, so a device's first entry is its oldest stream.
  const conns = new Set<Conn>();
  let stopped = false;
  const failed = (what: string, err: unknown) => log.error(what, { error_name: err instanceof Error ? err.name : typeof err });

  /** Unregisters; the person stops streaming only when this was their last stream. */
  const drop = (c: Conn) => {
    if (!conns.delete(c)) return false;
    if (c.ping !== null) clock.clearTimeout(c.ping);
    if (![...conns].some((o) => o.userId === c.userId)) {
      try {
        scheduler.setStreaming(c.userId, false);
      } catch (err) {
        failed("stream.set_streaming_failed", err);
      }
    }
    return true;
  };
  const shut = (c: Conn) => {
    if (!drop(c)) return;
    try {
      c.close();
    } catch (err) {
      failed("stream.close_failed", err);
    }
  };
  // A failing or backed-up stream is closed; the scheduler and the other streams carry on.
  const deliver = (c: Conn, e: StreamMessage) => {
    if (!conns.has(c)) return;
    try {
      c.send(e);
    } catch (err) {
      failed("stream.send_failed", err);
      shut(c);
    }
  };
  const statusFor = (userId: number): StatusResponse | null => {
    try {
      return buildStatus(ctx, userId);
    } catch (err) {
      failed("stream.status_failed", err);
      return null;
    }
  };

  const unsubscribe = scheduler.subscribe((e) => {
    if (e.type === "notify") {
      for (const c of [...conns]) if (c.userId === e.userId) deliver(c, e.event);
      return;
    }
    // One `changed` per reconcile pass, and one snapshot per person for all their streams.
    const built = new Map<number, StatusResponse | null>();
    for (const c of [...conns]) {
      if (!built.has(c.userId)) built.set(c.userId, statusFor(c.userId));
      const status = built.get(c.userId);
      if (status) deliver(c, { type: "status", status });
    }
  });

  return {
    open(userId, deviceId, send, close) {
      if (stopped) {
        close();
        return () => {};
      }
      // Reconciles, so the snapshot below reflects transitions already due.
      scheduler.setStreaming(userId, true);
      const c: Conn = { userId, deviceId, send, close, ping: null, noticed: new Set() };
      conns.add(c);
      const ownDevice = [...conns].filter((o) => o.deviceId === deviceId);
      for (const old of ownDevice.slice(0, -MAX_STREAMS_PER_DEVICE)) shut(old);
      const ping = () => {
        c.ping = clock.setTimeout(ping, STREAM_PING_MS);
        deliver(c, { ping: true });
      };
      c.ping = clock.setTimeout(ping, STREAM_PING_MS);
      const status = statusFor(userId);
      // Without its snapshot the client would show nothing and, with a live stream, not ask either. Closed, it connects again.
      if (status) deliver(c, { type: "status", status });
      else shut(c);
      return () => void drop(c);
    },
    tick() {
      for (const userId of new Set([...conns].map((c) => c.userId))) {
        try {
          scheduler.touch(userId);
        } catch (err) {
          failed("stream.contact_failed", err);
        }
      }
      for (const c of [...conns]) {
        try {
          const device = getDevice(db, c.deviceId);
          if (!device || device.user_id !== c.userId || getUser(db, c.userId)?.status !== "active") {
            shut(c);
            continue;
          }
          for (const d of pendingDeviceNotices(db, device)) {
            if (c.noticed.has(d.id)) continue;
            c.noticed.add(d.id);
            deliver(c, { type: "device_notice", device: toDeviceInfo(d) });
          }
        } catch (err) {
          failed("stream.tick_failed", err);
        }
      }
    },
    count: () => conns.size,
    closeAll() {
      stopped = true;
      unsubscribe();
      const all = [...conns];
      conns.clear();
      for (const c of all) {
        if (c.ping !== null) clock.clearTimeout(c.ping);
        try {
          c.close();
        } catch (err) {
          failed("stream.close_failed", err);
        }
      }
    },
  };
}
