import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { html } from "hono/html";
import type { ServiceContext } from "../../context";
import { PAGE_JS, STYLE_CSS } from "../../dashboard/assets";
import { buttonPage, nameText, page, plainPage } from "../../dashboard/layout";
import { dashboardPage } from "../../dashboard/page";
import { linkWorks, openLink, signedIn, visit, VIEWER_SESSION_TTL_MS } from "../../identity/viewers";
import { DASHBOARD_PERIODS, dashboardData } from "../../stats/dashboard";
import type { AppEnv } from "../app";

const COOKIE = "irl_dashboard";
const OPEN = "/dashboard/open/";

const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

/** PA-235. Outside every other middleware, and after the handler, so refusals and failures carry the headers too. */
export const dashboardHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  for (const [name, value] of Object.entries(HEADERS)) c.header(name, value);
  // The address of a link's page holds the token. same-origin would repeat it in the Referer of the style sheet, the
  // script and the press, where a proxy could log it. no-referrer would also blank the Origin that csrf() checks.
  c.header("Referrer-Policy", c.req.path.startsWith(OPEN) ? "strict-origin" : "same-origin");
};

/** The service is plain HTTP on loopback until phase 5, where some browsers drop a Secure cookie. Any other Host, or none, gets Secure. */
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const setSession = (c: Context<AppEnv>, session: string) =>
  setCookie(c, COOKIE, session, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/dashboard",
    maxAge: VIEWER_SESSION_TTL_MS / 1000,
    secure: !LOOPBACK_HOST.test(c.req.header("host") ?? ""),
  });

/** The managers' dashboard (D-58). It takes a browser session of its own, never a device key. dashboardHeaders runs group-wide (app.ts). */
export function registerDashboardRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/dashboard/style.css", (c) => c.body(STYLE_CSS, 200, { "Content-Type": "text/css; charset=utf-8" }));
  app.get("/dashboard/page.js", (c) => c.body(PAGE_JS, 200, { "Content-Type": "text/javascript; charset=utf-8" }));

  /** People open an old message again, so a signed-in browser goes on to the dashboard (PA-236). */
  const linkRefused = (c: Context<AppEnv>) => {
    const session = getCookie(c, COOKIE);
    return session !== undefined && signedIn(ctx, session) ? c.redirect("/dashboard", 303) : c.html(plainPage(), 404);
  };

  app.get(`${OPEN}:token`, (c) => (linkWorks(ctx, c.req.param("token")) ? c.html(buttonPage()) : linkRefused(c)));

  // Behind the proxy this service sees plain HTTP, so its own origin is never the browser's (PA-334).
  const origin = (from: string, c: Context) => from === new URL(c.req.url).origin || from === ctx.config.public_url;
  app.post(`${OPEN}:token`, csrf({ origin }), (c) => {
    const session = openLink(ctx, c.req.param("token"), getCookie(c, COOKIE) ?? null);
    if (session === null) return linkRefused(c);
    setSession(c, session);
    return c.redirect("/dashboard", 303);
  });

  app.get("/dashboard", (c) => {
    const session = getCookie(c, COOKIE);
    const viewer = session === undefined ? null : visit(ctx, session);
    if (session === undefined || viewer === null) return c.html(plainPage(), 401);
    setSession(c, session);
    const period = DASHBOARD_PERIODS.find((p) => p === c.req.query("period")) ?? "this-month";
    const data = dashboardData(ctx, { period, week: c.req.query("week") ?? null });
    return c.html(page(html`${dashboardPage(data)}<p class="note viewer">Signed in as ${nameText(viewer.name)}.</p>`));
  });
}
