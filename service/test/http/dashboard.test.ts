import { afterEach, beforeEach, expect, test } from "bun:test";
import { PAGE_JS } from "../../src/dashboard/assets";
import { createViewer, issueViewerLink, removeViewer, VIEWER_LINK_TTL_MS } from "../../src/identity/viewers";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

const DAY = 86_400_000;
const SETUP = { kind: "setup" } as const;
const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };
const PLAIN = "This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const add = (name = "Person A") => {
  const { viewer, token } = createViewer(t.ctx, name, SETUP);
  return { id: viewer.id, token, path: `/dashboard/open/${token}` };
};
const get = (path: string, headers: Record<string, string> = {}) => call(t.app, "GET", path, { headers });
const press = (path: string, headers: Record<string, string> = {}) => call(t.app, "POST", path, { headers: { ...SAME_ORIGIN, ...headers } });
/** The Cookie header a browser sends back after this answer. */
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
const signIn = async (path: string) => cookieOf(await press(path));
const sessions = () => t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM viewer_sessions")!.n;

/** Every kind of answer under /dashboard. */
async function everyAnswer(): Promise<Array<[number, Response]>> {
  const { path } = add();
  t.app.get("/dashboard/__error", () => {
    throw new Error("MARKER");
  });
  t.app.get("/dashboard/__string", () => {
    throw "MARKER";
  });
  const button = await get(path);
  const signedIn = await press(path);
  const cookie = cookieOf(signedIn);
  return [
    [200, button],
    [303, signedIn],
    [200, await get("/dashboard", { cookie })],
    [303, await get(path, { cookie })],
    [303, await press(path, { cookie })],
    [401, await get("/dashboard")],
    [404, await get(path)],
    [404, await press(path)],
    [403, await call(t.app, "POST", path)],
    [413, await call(t.app, "POST", path, { headers: SAME_ORIGIN, rawBody: "x".repeat(65_537) })],
    [404, await get("/dashboard/nothing")],
    [404, await get("/dashboard/")],
    [404, await call(t.app, "DELETE", "/dashboard")],
    [404, await call(t.app, "OPTIONS", path, { headers: { origin: "https://other.example", "access-control-request-method": "POST" } })],
    [200, await call(t.app, "HEAD", "/dashboard", { headers: { cookie } })],
    [500, await get("/dashboard/__error")],
    [500, await get("/dashboard/__string")],
    [200, await get("/dashboard/style.css")],
    [200, await get("/dashboard/page.js")],
  ];
}

test("Review Focus 6: fetching a link any number of times does not use it up", async () => {
  const { path } = add();
  for (let i = 0; i < 3; i++) {
    const page = await get(path);
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    const html = await page.text();
    expect(html).toContain('<main class="gate">');
    expect(html).toMatch(/<h1><svg class="logo"[^>]* role="img" aria-label="IRL Agent"/);
    expect(html).toContain("This link opens the dashboard in this browser. It works once.");
    expect(html.match(/<button[^>]*>.*?<\/button>/g)).toEqual(['<button type="submit">Open the dashboard</button>']);
    expect((await call(t.app, "HEAD", path)).status).toBe(200);
  }
  expect((await press(path)).status).toBe(303);
});

test("Review Focus 6: two presses at once sign in one browser", async () => {
  const { path } = add();
  const answers = await Promise.all([press(path), press(path)]);
  expect(answers.map((r) => r.status).sort()).toEqual([303, 404]);
  expect(answers.filter((r) => r.headers.has("set-cookie"))).toHaveLength(1);
  expect(sessions()).toBe(1);
});

test("Review Focus 6: a used link opened in a signed-in browser leads to the dashboard", async () => {
  const { path } = add();
  const cookie = await signIn(path);
  for (const res of [await get(path, { cookie }), await press(path, { cookie })]) {
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/dashboard");
    expect(res.headers.get("set-cookie")).toBeNull();
  }
  expect(sessions()).toBe(1);
  // A cookie of no session is not a signed-in browser.
  expect((await get(path, { cookie: "irl_dashboard=unknown" })).status).toBe(404);
});

test("after sign-in the address holds no token", async () => {
  const { path } = add();
  expect((await press(path)).headers.get("location")).toBe("/dashboard");
});

test("the cookie's attributes are exact, and Secure is left out on loopback only", async () => {
  const { id } = add();
  const attributes = async (headers: Record<string, string>) => {
    const res = await press(`/dashboard/open/${issueViewerLink(t.ctx, id, SETUP).token}`, headers);
    const visited = await get("/dashboard", { ...headers, cookie: cookieOf(res) });
    // Set again at each visit, with the same value.
    expect(visited.headers.get("set-cookie")).toBe(res.headers.get("set-cookie"));
    const [pair, ...rest] = res.headers.get("set-cookie")!.split("; ");
    expect(pair).toMatch(/^irl_dashboard=[\w-]{43}$/);
    return rest.sort();
  };
  const loopback = ["HttpOnly", "Max-Age=15552000", "Path=/dashboard", "SameSite=Lax"];
  for (const host of ["127.0.0.1:8787", "localhost", "LOCALHOST:8787", "[::1]:8787"]) expect([host, await attributes({ host })]).toEqual([host, loopback]);
  for (const host of ["lab.example", "lab.example:443", "localhost.lab.example", "127.0.0.1.lab.example", "lab.example:127.0.0.1", "xlocalhost", "10.0.0.1"]) {
    expect([host, await attributes({ host })]).toEqual([host, [...loopback, "Secure"]]);
  }
  // Without a Host, and whatever a forwarding header claims, the stricter cookie.
  expect(await attributes({})).toEqual([...loopback, "Secure"]);
  expect(await attributes({ host: "lab.example", "x-forwarded-host": "localhost", forwarded: "host=localhost", "x-forwarded-proto": "http" })).toContain("Secure");
});

test("a session ends 180 days after its last visit", async () => {
  const { path } = add();
  const cookie = await signIn(path);
  const visit = async () => (await get("/dashboard", { cookie })).status;
  t.clock.advance(179 * DAY);
  expect(await visit()).toBe(200);
  t.clock.advance(180 * DAY - 1);
  expect(await visit()).toBe(200);
  // Opening the old link is not a visit, so it does not renew the session.
  t.clock.advance(100 * DAY);
  expect((await get(path, { cookie })).status).toBe(303);
  t.clock.advance(80 * DAY);
  const ended = await get("/dashboard", { cookie });
  expect(ended.status).toBe(401);
  expect(ended.headers.get("set-cookie")).toBeNull();
  expect((await get(path, { cookie })).status).toBe(404);
});

test("the dashboard answers when the visit cannot be written, which is logged once until a write works again", async () => {
  const cookie = await signIn(add().path);
  const lines = () => t.logLines.filter((l) => l.includes("viewers.visit_not_recorded"));
  for (const failures of [1, 2]) {
    t.clock.advance(DAY);
    t.ctx.db.exec("PRAGMA query_only = ON");
    for (let i = 0; i < 2; i++) expect((await get("/dashboard", { cookie })).status).toBe(200);
    expect((await get("/dashboard", { cookie: "irl_dashboard=unknown" })).status).toBe(401);
    t.ctx.db.exec("PRAGMA query_only = OFF");
    expect(lines()).toHaveLength(failures);
    expect((await get("/dashboard", { cookie })).status).toBe(200);
    expect(t.ctx.db.get("SELECT last_visit_at FROM viewers")).toEqual({ last_visit_at: t.clock.now() });
  }
  expect(Object.keys(JSON.parse(lines()[0]!)).sort()).toEqual(["error_name", "event", "level", "ts"]);
});

test("a visit renews the session of that browser only", async () => {
  const a = add();
  const used = await signIn(a.path);
  const idle = await signIn(`/dashboard/open/${issueViewerLink(t.ctx, a.id, SETUP).token}`);
  const other = await signIn(add("Person B").path);
  t.clock.advance(100 * DAY);
  expect((await get("/dashboard", { cookie: used })).status).toBe(200);
  t.clock.advance(80 * DAY);
  const statuses = [];
  for (const cookie of [used, idle, other]) statuses.push((await get("/dashboard", { cookie })).status);
  expect(statuses).toEqual([200, 401, 401]);
});

test("signing in again with a new link ends the browser's earlier session", async () => {
  const a = add();
  const old = await signIn(a.path);
  const again = await press(`/dashboard/open/${issueViewerLink(t.ctx, a.id, SETUP).token}`, { cookie: old });
  expect(again.status).toBe(303);
  expect((await get("/dashboard", { cookie: old })).status).toBe(401);
  expect((await get("/dashboard", { cookie: cookieOf(again) })).status).toBe(200);
  expect(sessions()).toBe(1);
});

test("removing a viewer signs out every browser and cancels the link at once", async () => {
  const a = add();
  const other = await signIn(add("Person B").path);
  const cookies = [await signIn(a.path), await signIn(`/dashboard/open/${issueViewerLink(t.ctx, a.id, SETUP).token}`)];
  const unused = `/dashboard/open/${issueViewerLink(t.ctx, a.id, SETUP).token}`;
  for (const cookie of cookies) expect((await get("/dashboard", { cookie })).status).toBe(200);
  removeViewer(t.ctx, a.id, SETUP);
  for (const cookie of cookies) expect((await get("/dashboard", { cookie })).status).toBe(401);
  expect((await get(unused)).status).toBe(404);
  expect((await press(unused)).status).toBe(404);
  expect((await get("/dashboard", { cookie: other })).status).toBe(200);
});

test("unknown, used, expired and cancelled links give the same page and status", async () => {
  const expired = add().path;
  t.clock.advance(VIEWER_LINK_TTL_MS);
  const used = add().path;
  await press(used);
  const replaced = add();
  issueViewerLink(t.ctx, replaced.id, SETUP);
  const removed = add();
  removeViewer(t.ctx, removed.id, SETUP);
  const bodies = new Set<string>();
  const headers = new Set<string>();
  for (const path of ["/dashboard/open/unknown", `/dashboard/open/${"A".repeat(22)}`, "/dashboard/open/%FF", expired, used, replaced.path, removed.path]) {
    for (const res of [await get(path), await press(path)]) {
      expect([path, res.status]).toEqual([path, 404]);
      bodies.add(await res.text());
      headers.add(JSON.stringify([...res.headers]));
    }
  }
  expect(bodies.size).toBe(1);
  expect(headers.size).toBe(1);
  const [body] = bodies;
  expect(body).toContain(PLAIN);
  expect(body).toContain('<main class="gate">');
  // A visit without a session reads the same.
  expect(await (await get("/dashboard")).text()).toBe(body!);
});

test("every dashboard answer carries the security headers", async () => {
  for (const [status, res] of await everyAnswer()) {
    expect(res.status).toBe(status);
    const h = Object.fromEntries(res.headers);
    expect(h).toMatchObject({
      "content-security-policy": "default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
    expect(Object.keys(h).filter((k) => k.startsWith("access-control"))).toEqual([]);
  }
});

test("a link's page sends no token on in a Referer, and its form still names its origin", async () => {
  const { path } = add();
  // strict-origin: the origin alone, to this service too, where same-origin would send the whole address.
  for (const res of [await get(path), await press(path), await get(path), await call(t.app, "POST", path)]) expect(res.headers.get("referrer-policy")).toBe("strict-origin");
  for (const other of ["/dashboard", "/dashboard/style.css", "/dashboard/nothing"]) expect((await get(other)).headers.get("referrer-policy")).toBe("same-origin");
});

test("no other route's answers gain the dashboard's headers", async () => {
  for (const path of ["/healthz", "/nope", "/dashboards", "/api/client/status", "/api/admin/viewers", "/v1/models"]) {
    const headers = [...(await get(path)).headers.keys()];
    expect([path, headers.filter((h) => h !== "content-type")]).toEqual([path, []]);
  }
});

test("the pages hold no inline script or style, and load nothing from elsewhere", async () => {
  const { path } = add();
  const button = await (await get(path)).text();
  const cookie = await signIn(path);
  for (const html of [button, await (await get("/dashboard", { cookie })).text(), await (await get("/dashboard")).text()]) {
    expect(html).toStartWith("<!doctype html>");
    expect(html).toContain('<link rel="stylesheet" href="/dashboard/style.css">');
    expect(html).toContain('<script src="/dashboard/page.js" defer></script>');
    expect(html).not.toMatch(/\sstyle=|<style|\son\w+=|<script(?! src="\/dashboard\/page\.js" defer><\/script>)/);
    expect(html).not.toMatch(/https?:|\/\/\w/);
  }
  expect((await get("/dashboard/style.css")).headers.get("content-type")).toStartWith("text/css");
  expect((await get("/dashboard/page.js")).headers.get("content-type")).toStartWith("text/javascript");
});

test("the button's form posts to the page's own address, which is written nowhere in the page", async () => {
  const { path, token } = add();
  const html = await (await get(path)).text();
  expect(html.match(/<form[^>]*>/g)).toEqual(['<form method="post">']);
  expect(html).not.toContain(token);
});

test("the script disables the button at the first press, and does nothing on a page without a form", () => {
  const run = (form: unknown) => new Function("document", PAGE_JS)({ querySelector: (s: string) => (s === "form" ? form : null) });
  const button = { disabled: false };
  let submit: ((e: unknown) => void) | undefined;
  const form = {
    querySelector: (s: string) => (s === "button" ? button : null),
    addEventListener: (type: string, f: (e: unknown) => void) => void (type === "submit" && (submit = f)),
  };
  run(form);
  expect(button.disabled).toBe(false);
  submit!({ currentTarget: form });
  expect(button.disabled).toBe(true);
  expect(() => run(null)).not.toThrow();
});

test("the script enables the button again after a while, for a person who stopped the loading", () => {
  const button = { disabled: false };
  const timers: Array<[() => void, number]> = [];
  let submit: ((e: unknown) => void) | undefined;
  const form = { querySelector: () => button, addEventListener: (_: string, f: (e: unknown) => void) => void (submit = f) };
  new Function("document", "setTimeout", PAGE_JS)({ querySelector: (s: string) => (s === "form" ? form : null) }, (f: () => void, ms: number) => timers.push([f, ms]));
  const press: { currentTarget: unknown } = { currentTarget: form };
  submit!(press);
  // The browser clears it after the event.
  press.currentTarget = null;
  expect([button.disabled, timers.map(([, ms]) => ms)]).toEqual([true, [10_000]]);
  timers[0]![0]();
  expect(button.disabled).toBe(false);
});

test("a viewer's name with markup or direction marks stays isolated text", async () => {
  // U+2069 would end the isolate of <bdi>, and U+202E then reverse the text after it. Right-to-left letters and marks stay.
  const controls = "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
  const cookie = await signIn(add(`\u2069\u202e<img src=x onerror=alert(1)>"'&${controls}\u05d0\u200f`).path);
  expect(await (await get("/dashboard", { cookie })).text()).toContain("Signed in as <bdi>&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;\u05d0\u200f</bdi>.");
});

test("a press from another site is refused and uses nothing up", async () => {
  const { path } = add();
  const foreign: Array<Record<string, string>> = [
    { "sec-fetch-site": "cross-site", origin: "https://other.example" },
    { "sec-fetch-site": "same-site", origin: "https://other.lab.example" },
    { "sec-fetch-site": "cross-site", origin: "null", "content-type": "application/x-www-form-urlencoded" },
    {},
  ];
  for (const headers of foreign) {
    const res = await call(t.app, "POST", path, { headers });
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  }
  // Refused before anything else, so a browser that is signed in learns no more.
  const cookie = await signIn(add("Person B").path);
  expect((await call(t.app, "POST", path, { headers: { ...foreign[0], cookie } })).status).toBe(403);
  expect(sessions()).toBe(1);
  expect((await press(path)).status).toBe(303);
});

test("behind a TLS proxy the press works with Sec-Fetch-Site, and not with Origin alone", async () => {
  const { path } = add();
  const headers = { host: "lab.example", origin: "https://lab.example" };
  expect((await call(t.app, "POST", `http://lab.example${path}`, { headers })).status).toBe(403);
  const res = await call(t.app, "POST", `http://lab.example${path}`, { headers: { ...headers, ...SAME_ORIGIN } });
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe("/dashboard");
});

test("the press works from the origin of public_url, and from no other", async () => {
  t.cleanup();
  t = createTestContext({ public_url: "https://lab.example" });
  const { path } = add();
  const from = (origin: string) => call(t.app, "POST", `http://lab.example${path}`, { headers: { host: "lab.example", origin } });
  for (const origin of ["https://other.example", "https://lab.example.other.example", "https://lab.example:8443", "null"]) expect((await from(origin)).status).toBe(403);
  expect((await from("https://lab.example")).status).toBe(303);
});

test("a viewer's cookie opens no other route, and a device key does not open the dashboard", async () => {
  const cookie = await signIn(add().path);
  const session = cookie.split("=")[1]!;
  const routes = t.app.routes.filter((r) => r.method !== "ALL" && !/^\/(dashboard|healthz|install|api\/device\/enroll)/.test(r.path));
  expect(routes.length).toBeGreaterThan(40);
  for (const r of routes) {
    for (const authorization of [undefined, `Bearer ${session}`, `Bearer irld_${session}`]) {
      const headers: Record<string, string> = authorization === undefined ? { cookie } : { cookie, authorization };
      const res = await call(t.app, r.method, r.path.replace(/:\w+/g, "1"), { headers, ...(r.method === "GET" ? {} : { body: {} }) });
      expect([r.method, r.path, res.status]).toEqual([r.method, r.path, 401]);
    }
  }
  const admin = seedUser(t.ctx, { role: "admin" });
  const { key } = seedDevice(t.ctx, admin.id, { withCode: true });
  expect((await call(t.app, "GET", "/dashboard", { key })).status).toBe(401);
  expect((await get("/dashboard", { cookie: `irl_dashboard=${key}` })).status).toBe(401);
});

test("every registered route belongs to a known group", () => {
  const known = (path: string) => ["/v1/", "/api/client/", "/api/admin/", "/api/device/", "/dashboard/", "/install/"].some((g) => path.startsWith(g)) || ["/dashboard", "/healthz"].includes(path);
  expect(t.app.routes.filter((r) => !(r.path === "/*" && r.method === "ALL") && !known(r.path))).toEqual([]);
  // A dashboard route added later is listed here, beside its check for the session.
  expect(t.app.routes.filter((r) => r.path.startsWith("/dashboard") && r.method !== "ALL").map((r) => `${r.method} ${r.path}`).filter((r, i, all) => all.indexOf(r) === i)).toEqual([
    "GET /dashboard/style.css",
    "GET /dashboard/page.js",
    "GET /dashboard/open/:token",
    "POST /dashboard/open/:token",
    "GET /dashboard",
  ]);
});

test("the request log never holds a link or a cookie", async () => {
  const { path, token } = add();
  t.logLines.length = 0;
  await get(path);
  await call(t.app, "POST", path);
  const cookie = await signIn(path);
  await get(path);
  await get("/dashboard", { cookie });
  await get(`${path}/more`, { cookie });
  await get(`/dashboard?link=${token}`, { cookie });
  // A failure while the link is used: the error names neither.
  t.ctx.db.exec("DROP TABLE viewer_links");
  expect((await press(path, { cookie })).status).toBe(500);
  const log = t.logLines.join("\n");
  expect(log).not.toContain(token);
  expect(log).not.toContain(cookie.split("=")[1]!);
  const lines = t.logLines.map((l) => JSON.parse(l));
  expect(lines.filter((l) => l.event === "http.request").map((l) => [l.method, l.route, l.status])).toEqual([
    ["GET", "/dashboard/open/:token", 200],
    ["POST", "/dashboard/open/:token", 403],
    ["POST", "/dashboard/open/:token", 303],
    ["GET", "/dashboard/open/:token", 404],
    ["GET", "/dashboard", 200],
    ["GET", "/dashboard/*", 404],
    ["GET", "/dashboard", 200],
    ["POST", "/dashboard/open/:token", 500],
  ]);
});
