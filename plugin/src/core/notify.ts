import type { NotifyEvent } from "@irl/shared";
import { cardText, type CardInput } from "../view/cards";
import type { ClientState } from "./store";

/**
 * The data of the RPC event `toast` (PA-88). `event` names the service's event it tells of, with an ID that is the same
 * in every instance, and the instance that reports it, so a window shows it once (PA-402).
 */
export type ToastEvent = { title?: string; message: string; variant: "info" | "warning" | "success" | "error"; event?: { id: string; instance: number } };

/**
 * The toast for a stream event, if it has one: an S-12 warning (a `card` event of type `booking_warning`), a removal
 * from the queue, or a cancelled booking. `startOf` gives the start of one of the person's own bookings. A still-there
 * card is shown from `status.cards`, not as a toast. `now` is the plugin's clock.
 */
export function notifyToToast(e: NotifyEvent, s: ClientState, startOf: (bookingId: number) => string | null, now: number): ToastEvent | null {
  // The lab's zone comes only from a status: a time is never shown in the laptop's zone (S-23).
  const tz = s.status?.time_zone ?? null;
  let card: CardInput;
  if (e.type === "card" && e.card.type === "booking_warning") {
    if (tz === null) return null;
    card = e.card;
  } else if (e.type === "queue_removed") card = e;
  else if (e.type === "booking_cancelled") card = { type: "booking_cancelled", start_at: tz === null ? null : startOf(e.booking_id), by: e.by };
  else return null;
  // `now` decides whether a time shows its day (PA-108).
  const text = cardText(card, { now, tz: tz ?? "UTC", rules: s.rules });
  return { message: text.lines.join(" "), variant: "warning" };
}
