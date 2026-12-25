import type { ClientStorage } from "./file-storage";
import type { BookingInfo } from "./replies";

/** Far more than the service lists of a person's bookings, so none that it still lists is forgotten. */
const KEPT = 1000;

type Cancelled = BookingInfo & { end_reason: "admin" | "maintenance" };
/** The reasons that the service also names in its event `booking_cancelled`. */
const isCancelled = (b: BookingInfo): b is Cancelled => b.state === "cancelled" && (b.end_reason === "admin" || b.end_reason === "maintenance");

/**
 * What each account was told on this laptop, as lists of IDs in the state file. The service sends an event only to the
 * streams open at that moment, so a client that was away finds it in a later reply and looks here whether it is new.
 */
export function createTold(storage: ClientStorage) {
  let writes: Promise<unknown> = Promise.resolve();
  return {
    /** Null without a memory. */
    async read(key: string): Promise<unknown[] | null> {
      const stored = await storage.get(key);
      return Array.isArray(stored) ? stored : null;
    },
    /** Adds to the memory, which exists from then on. A failed write is dropped, and the next reply may be told again. */
    add(key: string, ids: Array<string | number>): void {
      const write = async () => {
        for (;;) {
          const stored = await storage.get(key);
          const known: unknown[] = Array.isArray(stored) ? stored : [];
          const fresh = ids.filter((id) => !known.includes(id));
          if (fresh.length === 0 && Array.isArray(stored)) return;
          if (await storage.compareAndSet(key, stored, [...known, ...fresh].slice(-KEPT))) return;
        }
      };
      writes = Promise.all([writes, write().catch(() => {})]);
    },
    /** Settles when every write so far has ended. */
    settled: () => writes,
  };
}

/**
 * The bookings cancelled by an admin or for maintenance, the earliest first, and those of them to tell. Without a memory,
 * as after an update of the client, only one that would still lie ahead: the others may have been told long ago.
 */
export function cancelledBookings(bookings: BookingInfo[], known: unknown[] | null, now: number): { all: Cancelled[]; fresh: Cancelled[] } {
  const all = bookings.filter(isCancelled).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  return { all, fresh: all.filter((b) => (known === null ? Date.parse(b.start_at) > now : !known.includes(b.id))) };
}
