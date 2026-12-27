import type { BookingRules, DeviceInfo } from "@irl/shared";
import { isKnown } from "../core/replies";
import type { ClientState } from "../core/store";
import { formatCountdown, formatDay, formatLabTime, formatLocalTime } from "./time";
import { cutName } from "./width";

/**
 * A card the TUI shows as a dialog: still there (S-09), Rejoin (S-27), I'm here (S-14), an offer to start (PA-35) and a
 * new device on the account (section 5.6).
 */
export type DialogCard =
  | { type: "still_there"; release_at: string | null }
  /** `resumes`: the service lets a paused agent go on by itself (PA-431), which one before that rule does not. */
  | { type: "rejoin"; resumes?: boolean }
  | { type: "here"; no_show_at: string | null }
  | { type: "offer"; expires_at: string | null }
  | { type: "device_notice"; device: DeviceInfo };

/** Every card, including those shown as toasts: the S-12 warning, a cancelled booking and a removal from the queue. */
export type CardInput =
  | DialogCard
  | { type: "booking_warning"; starts_at: string; minutes_before: number; kind: "booking" | "maintenance" | "queue" | "unknown" }
  | { type: "booking_cancelled"; start_at: string | null; by: "admin" | "maintenance" | "unknown" }
  | { type: "queue_removed"; reason: "contact_timeout" | "offer_lapsed" | "unknown" };

export interface CardText {
  /** Empty for a card shown as a toast. */
  title: string;
  lines: string[];
  /** Lines shown after `lines` in a scrolling area of `rows` rows. */
  scroll?: { lines: string[]; rows: number };
  buttons: string[];
}

export interface CardContext {
  now: number;
  tz: string;
  rules: BookingRules | null;
}

const MIN = 60_000;

/** PA-109: "1 minute", "5 minutes". */
const minutes = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;
/** PA-109: whole minutes from `now` until `iso`, rounded up, never below zero. */
const minutesUntil = (iso: string, now: number) => Math.max(0, Math.ceil((Date.parse(iso) - now) / MIN));

/** The copy of every card (section 4.6 and the plan's card table). Countdowns drop out while the timers are paused. */
export function cardText(card: CardInput, ctx: CardContext): CardText {
  const at = (iso: string) => formatLabTime(Date.parse(iso), ctx.tz, ctx.now);
  const several = (ctx.rules?.capacity ?? 1) > 1;
  switch (card.type) {
    case "still_there": {
      const lines = [];
      if (ctx.rules) lines.push(`No prompts for ${minutes(ctx.rules.quiet_release_minutes - ctx.rules.still_there_lead_minutes)}.`);
      // Paused timers (S-22) leave no release time.
      if (card.release_at === null) lines.push("Your booking will be released soon.");
      else lines.push(`Your booking is released in ${minutes(minutesUntil(card.release_at, ctx.now))}.`);
      return { title: "Are you still there?", lines, buttons: ["I'm still here", "Release it now"] };
    }
    case "rejoin":
      return {
        title: "Your turn has ended",
        lines: [
          "Your agent paused. Its next request is waiting.",
          "Rejoin to wait for the machine again.",
          ...(card.resumes ? [`It resumes once ${several ? "a seat" : "the machine"} is free for 5 minutes.`] : []),
        ],
        buttons: ["Rejoin the queue", "Cancel the request"],
      };
    case "here": {
      const within = card.no_show_at ? ` within ${formatCountdown(Date.parse(card.no_show_at) - ctx.now)}` : "";
      return { title: "Your booking has started", lines: [`Send a prompt or press I'm here${within}.`], buttons: ["I'm here"] };
    }
    case "offer": {
      const within = card.expires_at ? `within ${formatCountdown(Date.parse(card.expires_at) - ctx.now)}` : "soon";
      return { title: `${several ? "A seat" : "The machine"} is yours to start`, lines: [`Start ${within} or it passes to the next person.`], buttons: ["Start now"] };
    }
    case "device_notice": {
      const d = card.device;
      const when = Date.parse(d.enrolled_at);
      // The platform is cut too, so the line fits 80 columns with the longest name and platform the service allows.
      const line = `${cutName(d.name, 30)} (${cutName(d.platform, 16)}), ${formatDay(when, ctx.tz)} at ${formatLocalTime(when, ctx.tz)}.`;
      return { title: "A new device was added to your account", lines: [line, "If it was not you, remove it with /devices."], buttons: ["It was me", "Open /devices"] };
    }
    case "booking_warning": {
      // S-12 warnings also precede maintenance (PA-41), and the service says which. A warning sent already due keeps
      // its lead, so the minutes are counted from now (PA-109), but never above the lead: the client's reading of the
      // service's clock is a little behind.
      const left = `Your turn ends in ${minutes(Math.min(card.minutes_before, minutesUntil(card.starts_at, ctx.now)))}.`;
      if (card.kind === "queue") return { title: "", lines: [`Your booking ends at ${at(card.starts_at)} and someone is waiting. ${left}`, "Use /extend to keep the machine."], buttons: [] };
      const what = { booking: "A booking", maintenance: "Maintenance", unknown: "Other use of the machine" }[card.kind];
      return { title: "", lines: [`${what} starts at ${at(card.starts_at)}. ${left}`], buttons: [] };
    }
    case "booking_cancelled": {
      const which = card.start_at ? `Your booking at ${at(card.start_at)}` : "One of your bookings";
      if (card.by === "unknown") return { title: "", lines: [`${which} was cancelled.`], buttons: [] };
      const why = card.by === "admin" ? "by an admin" : "for maintenance";
      return { title: "", lines: [`${which} was cancelled ${why}.`, "The time is credited back."], buttons: [] };
    }
    case "queue_removed": {
      const why = { contact_timeout: ": no contact for 2 minutes", offer_lapsed: ": the machine was offered and not started", unknown: "" }[card.reason];
      return { title: "", lines: [`You left the queue${why}.`], buttons: [] };
    }
  }
}

/**
 * The card to show now, if any: the offer card while a hold is paused, since a paused agent does not wake on an offer
 * (PA-105) and its person has to start, else the Rejoin card while a hold is paused, the still-there card while the status holds
 * one, the I'm here or offer card while it is true and no request is held, because a held request is sent at once
 * (S-25), and last a new device on the account. Every card but Rejoin needs a status, for the lab's time zone. In a phase or
 * state of a later release the machine is not offered (PA-423).
 */
export function activeCard(s: ClientState): DialogCard | null {
  const offer = s.status && isKnown(s.status) && s.status.machine.offer?.to_you ? ({ type: "offer", expires_at: s.status.machine.offer.expires_at } as const) : null;
  if (s.hold?.mode === "paused") return offer ?? { type: "rejoin", ...(s.status?.machine.agents_may_resume !== undefined && { resumes: true }) };
  const st = s.status;
  if (!st) return null;
  const still = st.cards.find((c) => c.type === "still_there");
  if (still) return still;
  if (s.hold) return null;
  if (isKnown(st) && st.machine.reserved?.yours) return { type: "here", no_show_at: st.machine.reserved.no_show_at };
  if (offer) return offer;
  // PA-111: the oldest notice first, one card each, so "It was me" acknowledges only the device it names.
  const device = s.deviceNotices[0];
  return device ? { type: "device_notice", device } : null;
}
