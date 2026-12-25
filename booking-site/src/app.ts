import { timingSafeEqual } from "node:crypto";
import { SiteAsk, SitePollRequest, type SitePollResponse, type SiteView } from "@irl/shared";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import type { Clock } from "../../service/src/clock";
import { normalizeStudentId } from "../../service/src/identity/student-id";
import { PAGE_JS, STYLE_CSS } from "./assets";
import { bookingPage, messagePage, signInPage, type Chosen } from "./page";
import type { Relay } from "./relay";

const COOKIE = "irl_booking";
/** As long as the workstation keeps an unused session. Each visit starts it again on both sides. */
const COOKIE_SECONDS = 30 * 86_400;
/** Requests that reach the workstation, from one address in one minute. A lab may share one address. */
export const ASKS_PER_MINUTE = 120;
/** Wrong student IDs from one address in 15 minutes. Below the workstation's limit for the whole page, which one visitor could use up. */
export const REFUSED_IDS = 20;

const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};

const OFFLINE = "The lab's machine cannot be reached right now, so nothing was changed. Try again in a few minutes.";
const NO_ANSWER = "The lab's machine did not answer in time. Check your bookings before you try again.";
const BAD_ID = "That student ID does not work here. Check it for a typing mistake. If your account asks for a code on new devices, use a code instead.";
const BAD_CODE = "That code does not work. Check it for a typing mistake. Only the newest code works, once and for 10 minutes. Type /browser in IRL Agent for a new one.";
const TOO_MANY_IDS = "Too many wrong student IDs came from your network. Try again in 15 minutes, or use a code instead.";
const TOO_MANY = "Too many requests came from your network. Wait a minute and try again.";
const NOT_SIGNED_IN = "This browser is not signed in, so nothing was changed. Sign in and try again.";
const STILL_KNOWN = "This browser is signed out, but the lab's machine did not confirm it. To be sure, type /browser in IRL Agent and sign your browsers out there.";
/** After a change, on a page that cannot show the bookings: it claims nothing, because anyone can write that address. */
const CHECK = "Check your bookings before you book again.";
const DONE = { booked: "Booked.", cancelled: "Your booking is cancelled." };

/** The public booking site (D-62). It has no data of its own: every page is what the workstation answers at that moment. */
export function createSite(opts: { url: string; keySha256: string; relay: Relay; clock: Clock }): Hono {
  const { relay, clock } = opts;
  const { origin, pathname, protocol } = new URL(opts.url);
  const base = pathname.replace(/\/+$/, "");
  const home = base || "/";
  const app = new Hono({ strict: false }).basePath(home);

  app.use(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(HEADERS)) c.header(name, value);
  });

  /** Adds to the count of the visitor's address, which starts again with each window of time, and returns it. */
  function counter(windowMs: number): (c: Context, add: number) => number {
    const counts = new Map<string, number>();
    let current = 0;
    return (c, add) => {
      const window = Math.floor(clock.now() / windowMs);
      if (window !== current) counts.clear();
      current = window;
      // The proxy adds the address that it saw at the end, so a visitor cannot write that entry.
      const address = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "";
      // One IPv6 connection has 64 bits of addresses of its own, so only the first half of an address counts.
      const from = address.includes(".") ? address : address.split("::")[0]!.split(":").slice(0, 4).join(":");
      const n = Math.max(0, (counts.get(from) ?? 0) + add);
      counts.set(from, n);
      return n;
    };
  }
  const asks = counter(60_000);
  const refusedIds = counter(15 * 60_000);
  const tooMany = (c: Context) => asks(c, 1) > ASKS_PER_MINUTE;

  const cookie = { httpOnly: true, sameSite: "Lax", path: home, secure: protocol === "https:" } as const;
  const signOut = (c: Context) => void deleteCookie(c, COOKIE, cookie);

  /** The page as the workstation answers now, with a message, and the choices of a request that was refused. */
  async function show(c: Context, session: string | undefined, over: { problem?: string; done?: string; booked?: boolean; chosen?: Chosen; status?: 409 | 503 } = {}) {
    const chosen: Chosen = over.chosen ?? c.req.query();
    if (session === undefined) return c.html(signInPage(base));
    if (tooMany(c)) return c.html(messagePage(base, over.problem ?? (over.done ? `Too many requests came from your network. Wait a minute. ${CHECK}` : TOO_MANY), chosen), 429);
    const view = await askSession({ type: "view", session });
    if (view.type === "signed_out") {
      signOut(c);
      return c.html(signInPage(base, "This browser is no longer signed in."), 401);
    }
    if (view.type !== "view") {
      const why = view.type === "refused" ? view.message : view.type === "no_answer" ? "The lab's machine did not answer in time." : "The lab's machine cannot be reached right now.";
      const text = over.done ? `${why} ${CHECK}` : view.type === "refused" ? why : view.type === "no_answer" ? `${why} Try again in a moment.` : OFFLINE;
      return c.html(messagePage(base, over.problem ?? text, chosen), 503);
    }
    setCookie(c, COOKIE, session, { ...cookie, maxAge: COOKIE_SECONDS });
    return c.html(bookingPage(base, view satisfies SiteView, { ...over, chosen }), over.status ?? 200);
  }

  /** Asks only what the shared schema allows. A cookie or a form that nobody's browser made counts as signed out or refused. */
  async function askSession(ask: SiteAsk) {
    const valid = SiteAsk.safeParse(ask);
    if (valid.success) return relay.ask(valid.data);
    const session = valid.error.issues.some((i) => i.path[0] === "session");
    return session ? ({ type: "signed_out" } as const) : ({ type: "refused", message: "Choose a start and an end from the lists." } as const);
  }

  const form = [bodyLimit({ maxSize: 16_384 }), csrf({ origin })] as const;
  const field = async (c: Context, name: string) => {
    const value = (await c.req.parseBody())[name];
    return typeof value === "string" ? value : "";
  };

  app.get("/style.css", (c) => c.body(STYLE_CSS, 200, { "Content-Type": "text/css; charset=utf-8" }));
  app.get("/page.js", (c) => c.body(PAGE_JS, 200, { "Content-Type": "text/javascript; charset=utf-8" }));

  // A refused form leaves its own address in the browser, which a person may open again.
  app.get("/:form{sign-in|sign-out|book|cancel}", (c) => c.redirect(home, 303));
  app.get("/", (c) => {
    const done = c.req.query("done") ?? "";
    return show(c, getCookie(c, COOKIE), { done: Object.hasOwn(DONE, done) ? DONE[done as keyof typeof DONE] : undefined, booked: done === "booked" });
  });

  app.post("/sign-in", ...form, async (c) => {
    if (tooMany(c)) return c.html(signInPage(base, TOO_MANY), 429);
    const [id, code] = [await field(c, "student_id"), await field(c, "code")];
    // The workstation takes a student ID in either field.
    const isId = normalizeStudentId(id || code) !== null;
    // Counted before the workstation is asked and taken back unless it says no, so that guesses sent at once count too.
    if (isId && refusedIds(c, 1) > REFUSED_IDS) return c.html(signInPage(base, TOO_MANY_IDS), 429);
    const answer = await askSession({ type: "sign_in", code: (id || code).slice(0, 40) });
    if (isId && answer.type !== "signed_out") refusedIds(c, -1);
    if (answer.type === "signed_in") {
      // The session that this browser held before ends, as nobody could use it any more. Nothing waits for that: the new one stands either way.
      const old = getCookie(c, COOKIE);
      if (old !== undefined) void askSession({ type: "sign_out", session: old });
      setCookie(c, COOKIE, answer.session, { ...cookie, maxAge: COOKIE_SECONDS });
      return c.redirect(home, 303);
    }
    if (answer.type === "signed_out") return c.html(id ? signInPage(base, BAD_ID) : signInPage(base, BAD_CODE, true), 401);
    // A code is used up by an answer that got lost, so the person needs to know that a new one may be needed.
    const problem = answer.type === "refused" ? answer.message : answer.type === "offline" ? OFFLINE : `The lab's machine did not answer in time. ${id ? "Try again in a moment." : "Try the code again, or get a new one with /browser."}`;
    return c.html(signInPage(base, problem, !id), 503);
  });

  app.post("/sign-out", ...form, async (c) => {
    const session = getCookie(c, COOKIE);
    signOut(c);
    if (session === undefined) return c.redirect(home, 303);
    const answer = tooMany(c) ? null : await askSession({ type: "sign_out", session });
    return answer?.type === "signed_out" ? c.redirect(home, 303) : c.html(signInPage(base, STILL_KNOWN), 503);
  });

  /** Books or cancels, then shows the page again: from a new address after success, so that a reload does not repeat it. */
  async function change(c: Context, ask: (session: string) => SiteAsk, done: string, chosen: Chosen) {
    const session = getCookie(c, COOKIE);
    if (session === undefined) return c.html(signInPage(base, NOT_SIGNED_IN), 401);
    if (tooMany(c)) return c.html(messagePage(base, TOO_MANY, chosen), 429);
    const answer = await askSession(ask(session));
    if (answer.type === "done") return c.redirect(`${home}?${new URLSearchParams({ ...(chosen.day ? { day: chosen.day } : {}), ...(chosen.start ? { start: chosen.start } : {}), done })}`, 303);
    if (answer.type === "offline" || answer.type === "no_answer") return show(c, session, { problem: answer.type === "offline" ? OFFLINE : NO_ANSWER, chosen, status: 503 });
    return show(c, session, { problem: answer.type === "refused" ? answer.message : undefined, chosen, status: 409 });
  }

  app.post("/book", ...form, async (c) => {
    const [day, start, end, project] = [await field(c, "day"), await field(c, "start"), await field(c, "end"), await field(c, "project")];
    const ask = (session: string): SiteAsk => ({ type: "book", session, start_at: start, end_at: end, ...(project === "" ? {} : { project_id: Number(project) }) });
    return change(c, ask, "booked", { day, start, end, project });
  });

  app.post("/cancel", ...form, async (c) => {
    const [id, day] = [Number(await field(c, "id")), await field(c, "day")];
    return change(c, (session) => ({ type: "cancel", session, id }), "cancelled", { day });
  });

  const keyHash = Buffer.from(opts.keySha256, "hex");
  const isWorkstation = (c: Context) => {
    const key = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    return timingSafeEqual(new Bun.CryptoHasher("sha256").update(key).digest(), keyHash);
  };
  app.post(
    "/workstation",
    async (c, next) => (isWorkstation(c) ? next() : c.text("Unauthorized", 401)),
    bodyLimit({ maxSize: 4 * 1024 * 1024 }),
    async (c) => {
      const body = SitePollRequest.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.text("Bad request", 400);
      return c.json({ asks: await relay.poll(body.data.answers, c.req.raw.signal) } satisfies SitePollResponse);
    },
  );

  app.notFound((c) => c.html(messagePage(base, "There is no page at this address."), 404));
  app.onError((e, c) => {
    // hono's own refusals, such as a form from another site, are answers and not failures.
    if ("getResponse" in e && typeof e.getResponse === "function") return e.getResponse() as Response;
    console.error(`${new Date(clock.now()).toISOString()} ${e.name} in ${c.req.method} ${c.req.path}`);
    return c.html(messagePage(base, "The booking page could not finish this. Try again in a moment."), 500);
  });
  return app;
}
