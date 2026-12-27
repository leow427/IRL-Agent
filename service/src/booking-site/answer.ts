import type { SiteAnswer, SiteAsk } from "@irl/shared";
import { sharingOf, type ServiceContext } from "../context";
import { ApiError } from "../errors";
import { calendarFor, ownBookingsFor } from "../http/routes/sharing";
import { browserUser, signInBrowser, signOutBrowser } from "../identity/browsers";
import { listProjects, toProjectInfo } from "../records/projects";
import { createBooking, getBooking } from "../scheduler/bookings";
import { deadlines, reservedBooking } from "../scheduler/machine";
import { seatFor } from "../scheduler/seats";

/** How long the page tells a person that they missed a booking, or that someone else cancelled it. */
const MISSED_MS = 24 * 3_600_000;

function decide(ctx: ServiceContext, ask: SiteAsk): SiteAnswer {
  if (ask.type === "sign_in") {
    const session = signInBrowser(ctx, ask.code);
    return session === null ? { type: "signed_out" } : { type: "signed_in", session };
  }
  if (ask.type === "sign_out") {
    signOutBrowser(ctx, ask.session);
    return { type: "signed_out" };
  }
  // The person is always the session's, never one that the site names.
  const user = browserUser(ctx, ask.session);
  if (user === null) return { type: "signed_out" };
  if (ask.type === "book") {
    createBooking(ctx, user.id, { startAt: Date.parse(ask.start_at), endAt: Date.parse(ask.end_at), projectId: ask.project_id });
    return { type: "done" };
  }
  if (ask.type === "cancel") {
    const { scheduler } = sharingOf(ctx);
    scheduler.reconcile();
    const b = getBooking(ctx.db, ask.id);
    // This would end the person's turn, which only the terminal does (section 10.5). It may have started after the page was loaded.
    if (b?.owner_user_id === user.id && b.state === "active") return { type: "refused", message: "This booking is running now. To keep it longer, type /extend in IRL Agent. To end it, type /release." };
    scheduler.cancelBooking(ask.id, { kind: "owner", userId: user.id });
    return { type: "done" };
  }
  // Transitions already due apply first (A-4), so a booking that was just released is not shown.
  const { scheduler } = sharingOf(ctx);
  scheduler.reconcile();
  const now = ctx.clock.now();
  const seat = seatFor(scheduler.seats(), user.id);
  const startBy = reservedBooking(seat)?.ownerUserId === user.id ? deadlines(seat).noShowAt : null;
  const own = ownBookingsFor(ctx, user);
  return {
    type: "view",
    display_name: user.display_name,
    now: new Date(now).toISOString(),
    calendar: calendarFor(ctx, user.id),
    // The page shows no other history, so none leaves the workstation. A page of release 0.6.2 leaves the cancelled ones out.
    own: { ...own, bookings: own.bookings.filter((b) => b.state === "scheduled" || b.state === "active" || ((b.state === "no_show" || (b.state === "cancelled" && b.end_reason !== "owner")) && Date.parse(b.ended_at!) > now - MISSED_MS)) },
    start_by: startBy === null ? null : new Date(startBy).toISOString(),
    projects: listProjects(ctx.db, { activeOnly: true }).map(toProjectInfo),
  };
}

/** Answers one question of the booking site (D-62) by the rules that the client's API applies. */
export function answerAsk(ctx: ServiceContext, ask: SiteAsk): SiteAnswer {
  try {
    return decide(ctx, ask);
  } catch (e) {
    if (e instanceof ApiError) return { type: "refused", message: e.publicMessage };
    // The kind and the error's name only: a message could quote a code or a session.
    ctx.log.error("booking_site.ask_failed", { ask: ask.type, error_name: e instanceof Error ? e.name : typeof e });
    return { type: "refused", message: "The workstation could not finish this. Check your bookings before you try again." };
  }
}
