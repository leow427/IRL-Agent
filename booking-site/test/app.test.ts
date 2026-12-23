import { afterEach, beforeEach, expect, test } from "bun:test";
import { seedBooking } from "../../service/test/support/sharing-harness";
import { flush } from "../../service/test/support/wait";
import { ASKS_PER_MINUTE } from "../src/app";
import { readEnv } from "../src/main";
import { createBrowser, createLab, KEY, KEY_SHA256, type Lab } from "./support";

const HOUR = 3_600_000;
let lab: Lab;
let link: { stop(): void } | undefined;
beforeEach(() => {
  lab = createLab();
  link = lab.connect();
});
afterEach(() => {
  link?.stop();
  lab.t.cleanup();
});
const signedIn = async (l: Lab = lab, name = "Person A", path = "/book") => {
  const person = l.t.user(name);
  const browser = createBrowser(l);
  await browser.go(path);
  await browser.submit("sign-in", { code: l.code(person.device.id) });
  return { ...person, browser };
};

test("the page works under a path and at the root of a name, with and without a last slash", async () => {
  const { browser } = await signedIn();
  for (const path of ["/book", "/book/", "/book?day=2026-12-02"]) expect((await browser.go(path)).status).toBe(200);
  for (const file of ["style.css", "page.js"]) {
    expect(browser.html()).toContain(`"/book/${file}"`);
    expect((await lab.site.request(`/book/${file}`)).status).toBe(200);
  }
  expect((await lab.site.request("/other")).status).toBe(404);
  for (const form of ["sign-in", "sign-out", "book", "cancel"]) expect((await lab.site.request(`/book/${form}`)).headers.get("location")).toBe("/book");
  const root = createLab("https://book.example.org");
  const rootLink = root.connect();
  const b = await signedIn(root, "Person A", "/");
  expect(b.browser.text()).toContain("Person A");
  expect(b.browser.html()).toContain('"/style.css"');
  rootLink.stop();
  root.t.cleanup();
});

test("the session is in a cookie that scripts and other sites cannot use, and every reply has the headers", async () => {
  const person = lab.t.user("Person A");
  const res = await lab.site.request("/book/sign-in", { method: "POST", headers: { origin: "https://lab.example.org" }, body: new URLSearchParams({ code: lab.code(person.device.id) }) });
  expect(res.status).toBe(303);
  const cookie = res.headers.get("set-cookie")!;
  for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/book", "Max-Age=2592000"]) expect(cookie).toContain(part);
  for (const path of ["/book", "/book/style.css", "/book/nothing"]) {
    const { headers } = await lab.site.request(path);
    expect(headers.get("content-security-policy")).toStartWith("default-src 'none'");
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("x-frame-options")).toBe("DENY");
  }
});

test("a form sent from another site changes nothing", async () => {
  const { browser } = await signedIn();
  for (const form of ["book", "sign-out"]) {
    expect((await browser.submit(form, {}, "https://evil.example")).status).toBe(403);
    await browser.go("/book");
  }
  expect(browser.text()).toContain("You have no bookings coming up.");
});

test("names and anything in the address or a form are shown as text", async () => {
  const { browser, user } = await signedIn(lab, "<img src=x onerror=alert(1)>");
  const other = lab.t.user('</b><script>"&');
  seedBooking(lab.t, other.user.id, lab.t.clock.now() + HOUR, lab.t.clock.now() + 2 * HOUR);
  lab.t.ctx.db.run("INSERT INTO projects (name, active, created_at) VALUES ('</option><script>', 1, 0)");
  const start = new Date(lab.t.clock.now() + 3 * HOUR).toISOString();
  await browser.go(`/book?day=${encodeURIComponent('"><script>')}&start=${encodeURIComponent('"><script>')}&done=${encodeURIComponent("<script>")}`);
  for (const html of [browser.html(), (await browser.submit("book", { day: '"><script>', start: '"><script>', end: "x", project: "<script>" }), browser.html())]) {
    expect(html).not.toMatch(/<script>|<img/);
    expect(html).toContain("&lt;img src=x");
  }
  expect(browser.text()).toContain("Choose a start and an end from the lists.");
  await browser.submit("book", { start, end: new Date(Date.parse(start) + HOUR).toISOString() });
  expect(lab.t.ctx.db.all("SELECT owner_user_id FROM bookings ORDER BY id DESC LIMIT 1")).toEqual([{ owner_user_id: user.id }]);
});

test("a made-up cookie is signed out without a question to the workstation", async () => {
  const browser = createBrowser(lab);
  browser.setCookie("irl_booking=nonsense");
  expect((await browser.go("/book")).status).toBe(401);
  expect(browser.cookie()).toBe("");
  browser.setCookie(`irl_booking=${"a".repeat(43)}`);
  expect((await browser.go("/book")).status).toBe(401);
});

test("only the workstation's key opens its address", async () => {
  link!.stop();
  link = undefined;
  await flush();
  const poll = (headers: Record<string, string>, body = '{"answers":[]}') => lab.site.request("/book/workstation", { method: "POST", headers, body });
  for (const authorization of ["", "Bearer", `Bearer ${KEY}x`, `Bearer ${KEY_SHA256}`, KEY]) expect((await poll({ authorization })).status).toBe(401);
  const ok = { authorization: `Bearer ${KEY}` };
  for (const body of ["", "{}", '{"answers":[{"id":"1","answer":{"type":"done"}}]}']) expect((await poll(ok, body)).status).toBe(400);
  const held = poll(ok);
  await flush();
  lab.t.clock.advance(30_000);
  expect(await (await held).json()).toEqual({ asks: [] });
});

test("one address gets a limited number of questions a minute, and what a visitor writes in the header does not help", async () => {
  const send = (n: number, by = "203.0.113.5") =>
    lab.site.request("/book/sign-in", { method: "POST", headers: { origin: "https://lab.example.org", "x-forwarded-for": `198.51.100.${n % 250}, ${by}` }, body: new URLSearchParams({ code: "nothing" }) });
  // Spread over the minute, below the workstation's own limit.
  let last = 0;
  for (let i = 0; i <= ASKS_PER_MINUTE; i++) {
    last = (await send(i)).status;
    if (i % 10 === 9) lab.t.clock.advance(3_000);
  }
  expect(last).toBe(429);
  expect((await send(0, "203.0.113.6")).status).toBe(401);
  lab.t.clock.advance(60_000);
  await flush();
  expect((await send(0)).status).toBe(401);
});

test("a booking that is running has no Cancel, and one that starts while the page is open is not cancelled either", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  seedBooking(lab.t, user.id, now, now + HOUR);
  seedBooking(lab.t, user.id, now + 3 * HOUR, now + 4 * HOUR);
  await browser.go("/book");
  // The person starts it in the terminal, after the page was loaded.
  lab.t.sharing.scheduler.imHere(user.id);
  expect((await browser.submit("cancel")).status).toBe(409);
  expect(browser.text()).toContain("type /release in IRL Agent");
  expect(browser.text()).toContain("9:00 AM to 10:00 AM, running now");
  expect(browser.html().match(/action="\/book\/cancel"/g)).toHaveLength(1);
  expect(lab.t.ctx.db.all("SELECT state FROM bookings ORDER BY start_at")).toEqual([{ state: "active" }, { state: "scheduled" }]);
});

test("a booking that was the last request of the minute is still confirmed", async () => {
  const person = lab.t.user("Person A");
  const browser = createBrowser(lab);
  await browser.go("/book");
  await browser.submit("sign-in", { code: lab.code(person.device.id) });
  // The sign-in and the page after it were two.
  for (let i = 2; i < ASKS_PER_MINUTE - 1; i++) {
    await browser.go("/book");
    if (i % 10 === 9) lab.t.clock.advance(3_000);
  }
  expect((await browser.submit("book")).status).toBe(429);
  expect(browser.text()).toContain("Booked.");
  // The machine can also go away between the booking and the page after it.
  link!.stop();
  lab.t.clock.advance(60_000);
  await flush();
  await browser.go("/book?done=booked");
  expect(browser.text()).toContain("Booked.");
  expect(browser.text()).not.toContain("nothing was changed");
});

test("signing out while the workstation is away says that the sign-in there still stands", async () => {
  const { browser } = await signedIn();
  link!.stop();
  lab.t.clock.advance(60_000);
  await flush();
  expect((await browser.submit("sign-out")).status).toBe(503);
  expect(browser.cookie()).toBe("");
  expect(browser.text()).toContain("type /browser in IRL Agent");
});

test("times of any length do not take the link down", async () => {
  const { browser } = await signedIn();
  const time = `2026-12-02T15:00:00.${"0".repeat(7_000)}Z`;
  const junk = Array.from({ length: 7 }, () => lab.site.request("/book/book", { method: "POST", headers: { cookie: `irl_booking=${"a".repeat(43)}`, origin: "https://lab.example.org" }, body: new URLSearchParams({ start: time, end: time }) }));
  await flush();
  expect(lab.t.logLines.join("\n")).not.toContain("booking_site.unreachable");
  await Promise.all(junk);
  expect((await browser.go("/book")).status).toBe(200);
});

test("one IPv6 connection counts as one address", async () => {
  const send = (from: string) => lab.site.request("/book/sign-in", { method: "POST", headers: { origin: "https://lab.example.org", "x-forwarded-for": from }, body: new URLSearchParams({ code: "nothing" }) });
  let last = 0;
  for (let i = 0; i <= ASKS_PER_MINUTE; i++) {
    last = (await send(`2001:db8:1:2:${i.toString(16)}::1`)).status;
    if (i % 10 === 9) lab.t.clock.advance(3_000);
  }
  expect(last).toBe(429);
  expect((await send("2001:db8:1:2::9")).status).toBe(429);
  expect((await send("2001:db8:1:3::9")).status).toBe(401);
});

test("junk from a few addresses does not keep a signed-in person from the page", async () => {
  const { browser } = await signedIn();
  for (let second = 0; second < 50; second++) {
    await Promise.all(Array.from({ length: 8 }, (_, i) => lab.site.request("/book", { headers: { cookie: `irl_booking=${"a".repeat(43)}`, "x-forwarded-for": `203.0.113.${i % 4}` } })));
    lab.t.clock.advance(1_000);
    await flush();
  }
  const page = browser.go("/book");
  await flush();
  expect((await page).status).toBe(200);
});

test("the day shows other people's times, the person's own and maintenance, and offers only what is free", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  seedBooking(lab.t, lab.t.user("Person B").user.id, now + HOUR, now + 2 * HOUR);
  seedBooking(lab.t, user.id, now + 3 * HOUR, now + 4 * HOUR);
  lab.t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_by_user_id, created_at) VALUES (?, ?, ?, ?)", now + 5 * HOUR + 7 * 60_000, now + 6 * HOUR, user.id, now);
  await browser.go("/book");
  const text = browser.text();
  for (const shown of ["Person B 10:00 AM to 11:00 AM", "You 12:00 PM to 1:00 PM", "Maintenance 2:07 PM to 3:00 PM", "Times are in the lab's time zone, America/Chicago."]) expect(text).toContain(shown);
  const starts = [.../id="start"[\s\S]*?<\/select>/.exec(browser.html())![0].matchAll(/>(\d[^<]+)</g)].map((m) => m[1]);
  expect(starts).toContain("11:00 AM");
  for (const taken of ["10:00 AM", "10:45 AM", "12:00 PM", "2:00 PM", "2:45 PM"]) expect(starts).not.toContain(taken);
  // Tomorrow is empty and has its own page.
  await browser.go("/book?day=2026-12-02");
  expect(browser.text()).toContain("Nothing is booked");
});

test("the days on which the clocks change have 23 and 25 hours on the rule", async () => {
  for (const [at, day, hours] of [["2026-03-07T18:00:00Z", "2026-03-08", 23], ["2026-10-31T18:00:00Z", "2026-11-01", 25]] as const) {
    const l = createLab();
    const go = l.connect();
    l.t.clock.advance(Date.parse(at) - l.t.clock.now());
    const { browser } = await signedIn(l);
    await browser.go(`/book?day=${day}`);
    expect(browser.html()).toContain(`data-rows="${hours * 4}"`);
    expect(browser.html().match(/class="tick hour/g)).toHaveLength(hours);
    go.stop();
    l.t.cleanup();
  }
});

test("the server's settings are checked at the start", () => {
  const good = { IRL_SITE_URL: "https://lab.example.org/book", IRL_SITE_KEY_SHA256: KEY_SHA256 };
  expect(readEnv(good)).toEqual({ url: "https://lab.example.org/book", keySha256: KEY_SHA256, port: 8790 });
  expect(readEnv({ ...good, PORT: "9000" }).port).toBe(9000);
  expect(() => readEnv({ ...good, IRL_SITE_URL: undefined })).toThrow("IRL_SITE_URL");
  expect(() => readEnv({ ...good, IRL_SITE_URL: "http://lab.example.org" })).toThrow("IRL_SITE_URL must use https.");
  for (const key of [undefined, KEY, KEY_SHA256.toUpperCase()]) expect(() => readEnv({ ...good, IRL_SITE_KEY_SHA256: key })).toThrow("IRL_SITE_KEY_SHA256");
  expect(() => readEnv({ ...good, PORT: "x" })).toThrow("PORT");
});
