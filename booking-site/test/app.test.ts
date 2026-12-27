import { afterEach, beforeEach, expect, test } from "bun:test";
import { THEME_CSS } from "../../service/src/dashboard/assets";
import { seedBooking } from "../../service/test/support/sharing-harness";
import { answerAsk } from "../../service/src/booking-site/answer";
import { browserUser, countBrowsers, signInBrowser } from "../../service/src/identity/browsers";
import { seedUser } from "../../service/test/support/harness";
import { flush } from "../../service/test/support/wait";
import { ASKS_PER_MINUTE, createSite, REFUSED_IDS } from "../src/app";
import { PAGE_JS, STYLE_CSS } from "../src/assets";
import { readEnv } from "../src/main";
import { bookingPage } from "../src/page";
import { ANSWER_WAIT_MS, type Relay } from "../src/relay";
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
  expect(browser.text()).toContain("To keep it longer, type /extend in IRL Agent. To end it, type /release.");
  expect(browser.text()).toContain("9:00 AM to 10:00 AM, running now");
  expect(browser.html().match(/action="\/book\/cancel"/g)).toHaveLength(1);
  expect(lab.t.ctx.db.all("SELECT state FROM bookings ORDER BY start_at")).toEqual([{ state: "active" }, { state: "scheduled" }]);
});

test("a booking that was the last request of the minute is not claimed, and Try again confirms it", async () => {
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
  expect(browser.text()).toContain("Wait a minute. Check your bookings before you book again.");
  expect(browser.text()).not.toContain("Booked");
  const again = /class="again" href="([^"]+)"/.exec(browser.html())![1]!.replaceAll("&amp;", "&");
  lab.t.clock.advance(60_000);
  await flush();
  await browser.go(again);
  expect(browser.text()).toContain("Booked: Tue 1,");
  expect(browser.html()).not.toContain('action="/book/book"');
  // The machine can also go away between the booking and the page after it. Anyone can write that address, so it claims nothing.
  link!.stop();
  lab.t.clock.advance(60_000);
  await flush();
  await browser.go(again);
  expect(browser.text()).toContain("machine cannot be reached right now. Check your bookings before you book again.");
  expect(browser.text()).not.toMatch(/Booked|nothing was changed/);
  expect(browser.html()).toContain(`href="${again.replaceAll("&", "&amp;")}">Try again`);
  // A name that every object has is no message.
  await browser.go("/book?done=constructor");
  expect(browser.text()).toContain("nothing was changed");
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

test("a sign-in ends the session that the browser held before, and a failed one does not", async () => {
  const { browser, user, device } = await signedIn();
  const old = browser.cookie();
  // The sign-in page was left open in another tab.
  const send = (code: string) => lab.site.request("/book/sign-in", { method: "POST", headers: { cookie: old, origin: "https://lab.example.org" }, body: new URLSearchParams({ code }) });
  expect((await send("nothing")).status).toBe(401);
  await flush();
  expect(browserUser(lab.t.ctx, old.split("=")[1]!)?.id).toBe(user.id);
  const res = await send(lab.code(device.id));
  expect(res.status).toBe(303);
  await flush();
  expect(browserUser(lab.t.ctx, old.split("=")[1]!)).toBeNull();
  expect(browserUser(lab.t.ctx, /irl_booking=([^;]+)/.exec(res.headers.get("set-cookie")!)![1]!)?.id).toBe(user.id);
  expect(countBrowsers(lab.t.ctx, user.id)).toBe(1);
});

test("a sign-in stands, and is not held up, when the session before it cannot be ended", async () => {
  const session = "b".repeat(43);
  const asked: string[] = [];
  const relay = { ask: (ask: { type: string }) => (asked.push(ask.type), ask.type === "sign_in" ? Promise.resolve({ type: "signed_in", session }) : new Promise(() => {})), poll: () => Promise.resolve([]) } as unknown as Relay;
  const site = createSite({ url: lab.url, keySha256: KEY_SHA256, relay, clock: lab.t.clock });
  const res = await site.request("/book/sign-in", { method: "POST", headers: { cookie: `irl_booking=${"a".repeat(43)}`, origin: "https://lab.example.org" }, body: new URLSearchParams({ code: "ABCD-1234" }) });
  expect([res.status, res.headers.get("set-cookie")!.split(";")[0]]).toEqual([303, `irl_booking=${session}`]);
  expect(asked).toEqual(["sign_in", "sign_out"]);
});

test("a booking or a cancellation from a browser that was signed out meanwhile says that nothing was changed", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  seedBooking(lab.t, user.id, now + 3 * HOUR, now + 4 * HOUR);
  for (const form of ["book", "cancel"]) {
    await browser.go("/book");
    const cookie = browser.cookie();
    // Signed out in another tab.
    browser.setCookie("");
    expect((await browser.submit(form)).status).toBe(401);
    expect(browser.text()).toContain("This browser is not signed in, so nothing was changed.");
    browser.setCookie(cookie);
  }
  expect(lab.t.ctx.db.all("SELECT state FROM bookings")).toEqual([{ state: "scheduled" }]);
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

test("a wrong entry says what to do, with the form that was used open", async () => {
  const browser = createBrowser(lab);
  await browser.go("/book");
  expect(browser.html()).not.toContain("<details open>");
  await browser.submit("sign-in", { code: "nothing" });
  expect(browser.text()).toContain("That code does not work.");
  expect(browser.html()).toContain("<details open>");
  await browser.submit("sign-in", { student_id: "7000001" });
  expect(browser.text()).toContain("That student ID does not work here.");
  expect(browser.html()).not.toContain("<details open>");
  expect(lab.t.logLines.join()).not.toContain("7000001");
});

test("wrong student IDs from one address stop that address only, and a code still works there", async () => {
  const person = lab.t.user("Person A");
  seedUser(lab.t.ctx, { displayName: "Person B", studentId: "7000099" });
  const send = async (field: Record<string, string>, by = "203.0.113.5") => {
    const res = await lab.site.request("/book/sign-in", { method: "POST", headers: { origin: "https://lab.example.org", "x-forwarded-for": by }, body: new URLSearchParams(field) });
    return [res.status, await res.text()] as const;
  };
  for (let i = 0; i < REFUSED_IDS; i++) expect((await send({ student_id: String(7_000_000 + i) }))[0]).toBe(401);
  const [status, html] = await send({ student_id: "7000099" });
  expect(status).toBe(429);
  expect(html).toContain("Too many wrong student IDs came from your network. Try again in 15 minutes, or use a code instead.");
  // The workstation takes a student ID in the other field too.
  expect((await send({ code: "7000099" }))[0]).toBe(429);
  expect((await send({ code: lab.code(person.device.id) }))[0]).toBe(303);
  expect((await send({ student_id: "7000099" }, "203.0.113.6"))[0]).toBe(303);
  // One address stays below the workstation's limit for the whole page.
  expect(REFUSED_IDS).toBeLessThan(lab.t.ctx.settings.get("enroll.service_max_failures") / 2);
  lab.t.clock.advance(15 * 60_000);
  await flush();
  expect((await send({ student_id: "7000099" }))[0]).toBe(303);
});

test("wrong student IDs sent all at once do not get past the limit of their address", async () => {
  seedUser(lab.t.ctx, { displayName: "Person B", studentId: "7000099" });
  const send = async (student_id: string, by: string) =>
    (await lab.site.request("/book/sign-in", { method: "POST", headers: { origin: "https://lab.example.org", "x-forwarded-for": by }, body: new URLSearchParams({ student_id }) })).status;
  const all = await Promise.all(Array.from({ length: 60 }, (_, i) => send(String(7_000_000 + i), "203.0.113.5")));
  expect(all.filter((status) => status === 401)).toHaveLength(REFUSED_IDS);
  expect(all.filter((status) => status === 429)).toHaveLength(60 - REFUSED_IDS);
  expect(await send("7000099", "203.0.113.6")).toBe(303);
});

test("people behind one address who sign in with the right student ID do not use up its limit", async () => {
  for (let i = 0; i <= REFUSED_IDS; i++) {
    seedUser(lab.t.ctx, { studentId: String(7_000_100 + i) });
    const res = await lab.site.request("/book/sign-in", { method: "POST", headers: { origin: "https://lab.example.org", "x-forwarded-for": "203.0.113.5" }, body: new URLSearchParams({ student_id: String(7_000_100 + i) }) });
    expect(res.status).toBe(303);
  }
});

test("a shared computer does not offer the student IDs that were typed on it", async () => {
  const browser = createBrowser(lab);
  await browser.go("/book");
  expect(browser.html()).toMatch(/<input id="student-id"[^>]* autocomplete="off">/);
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
    // Up to 7 AM on the wall clock, not 28 quarters after midnight.
    expect(browser.html()).toContain(`data-night="${(hours - 17) * 4}"`);
    go.stop();
    l.t.cleanup();
  }
});

test("the night takes little room until something is in it", async () => {
  const { browser, user } = await signedIn();
  const night = Date.parse("2026-12-02T08:00:00Z"); // 2 AM in the lab.
  // Today's rule begins at 9 AM.
  expect(browser.html()).not.toContain("data-night");
  await browser.go("/book?day=2026-12-02");
  expect(browser.html()).toContain('data-night="28"');
  // Every hour is still on the rule.
  expect(browser.html().match(/class="tick hour/g)).toHaveLength(24);
  await browser.go(`/book?day=2026-12-02&start=${new Date(night).toISOString()}`);
  expect(browser.html()).not.toContain("data-night");
  seedBooking(lab.t, user.id, night, night + HOUR);
  await browser.go("/book?day=2026-12-02");
  expect(browser.html()).not.toContain("data-night");
  // One that only ends in the night counts too.
  seedBooking(lab.t, user.id, Date.parse("2026-12-04T05:30:00Z"), Date.parse("2026-12-04T06:30:00Z"));
  await browser.go("/book?day=2026-12-04");
  expect(browser.html()).not.toContain("data-night");
  await browser.go("/book?day=2026-12-03");
  expect(browser.html()).toContain("data-night");
});

test("today before 7 AM, only the hours that are left of the night are low", async () => {
  lab.t.clock.advance(Date.parse("2026-12-02T11:20:00Z") - lab.t.clock.now()); // 5:20 AM in the lab.
  const { browser } = await signedIn();
  await browser.go("/book?start=2026-12-02T15:00:00.000Z");
  expect(browser.html()).toContain('data-night="8"');
});

test("the script is valid, and the browser does not restore the lists behind its back", async () => {
  const { browser } = await signedIn();
  expect(browser.html()).toContain('action="/book/book" autocomplete="off"');
  expect(() => new Function(PAGE_JS)).not.toThrow();
});

test("a form that was sent is locked while its answer can still come, and opens again without a reload", () => {
  const listeners: Record<string, (e: unknown) => void> = {};
  const form = { dataset: {} as Record<string, unknown> };
  new Function("addEventListener", "document", PAGE_JS)((type: string, f: (e: unknown) => void) => void (listeners[type] = f), { forms: [form], querySelector: () => null, getElementById: () => null });
  const submit = (timeStamp: number) => {
    let sent = true;
    listeners.submit!({ target: form, timeStamp, preventDefault: () => void (sent = false) });
    return sent;
  };
  expect(submit(1_000)).toBe(true);
  // The site may wait twice: for the change, and then for the page that shows it.
  for (const at of [1_001, 1_000 + 2 * ANSWER_WAIT_MS]) expect(submit(at)).toBe(false);
  // The browser's Stop tells the page nothing, so only the time opens the form. It then locks again.
  expect(submit(60_000)).toBe(true);
  expect(submit(60_001)).toBe(false);
  // Back to the page.
  listeners.pageshow!({});
  expect(submit(60_002)).toBe(true);
});

test("the chosen time is written on the rule, as in the form", async () => {
  const { browser } = await signedIn();
  await browser.go("/book?day=2026-12-02");
  expect(browser.html()).toMatch(/<div class="pick [^"]+"><b>9:00 AM to 10:00 AM<\/b> <span>not booked yet<\/span><\/div>/);
});

test("a person's own bookings come before the day, the first two open and the rest folded", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  const seed = (i: number) => seedBooking(lab.t, user.id, now + (i * 24 + 3) * HOUR, now + (i * 24 + 4) * HOUR);
  for (const i of [1, 2]) seed(i);
  await browser.go("/book");
  const html = browser.html();
  expect(html.indexOf("Your bookings")).toBeGreaterThan(0);
  expect(html.indexOf("Your bookings")).toBeLessThan(html.indexOf('class="rule"'));
  expect(html.indexOf('class="rule"')).toBeLessThan(html.indexOf('id="start"'));
  expect(html).not.toContain('class="more"');
  for (const i of [3, 4, 5]) seed(i);
  await browser.go("/book");
  expect(browser.html()).toMatch(/<details class="more"><summary>3 more<\/summary>/);
  expect(browser.html().match(/action="\/book\/cancel"/g)).toHaveLength(5);
  // Each one needs a second step.
  expect(browser.html().match(/<details><summary>(?:(?!<\/details>)[\s\S])*action="\/book\/cancel"/g)).toHaveLength(5);
  // The open fold is a <details> too. A rule for the open step of one booking must not reach every Cancel in it.
  expect(STYLE_CSS).toContain(".mine li details[open] .shut");
  expect(STYLE_CSS).not.toMatch(/\.mine details/);
  // A person who cancels one may want to cancel another.
  await browser.go("/book?done=cancelled");
  expect(browser.html()).toContain('<details class="more" open>');
});

test("the page has the dashboard's look, and no inline style or script", async () => {
  const { browser } = await signedIn();
  const pages = [browser.html(), await (await lab.site.request("/book")).text(), await (await lab.site.request("/book/nothing")).text()];
  for (const html of pages) {
    expect(html).toMatch(/<h1><svg class="logo"[^>]* role="img" aria-label="IRL Agent"/);
    expect(html).not.toMatch(/\sstyle=|<style|\son\w+=|<script(?! src="\/book\/page\.js" defer><\/script>)/);
  }
  expect(STYLE_CSS).toStartWith(THEME_CSS);
  expect(STYLE_CSS).not.toMatch(/url\(|@import|@font-face/);
});

test("how to choose on the rule is said only where the script makes it true", async () => {
  const { browser } = await signedIn();
  expect(browser.html()).toMatch(/<p class="hint" aria-hidden="true" hidden>/);
  expect(PAGE_JS).toContain('document.querySelector(".hint").hidden = false');
});

test("after a booking the page names it and has nothing that a second tap could book", async () => {
  const { browser, user } = await signedIn();
  const start = lab.t.clock.now() + 26 * HOUR;
  await browser.go("/book?day=2026-12-02");
  await browser.submit("book", { start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() });
  expect(browser.text()).toContain("Booked: Wed 2, 11:00 AM to 12:00 PM");
  expect(browser.html()).not.toMatch(/action="\/book\/book"|class="pick|class="hint"/);
  expect(browser.html()).toMatch(/<a class="again" href="\/book\?day=2026-12-02">Book another time<\/a>/);
  // The rule's links still choose a time.
  expect(browser.html()).toContain('href="/book?day=2026-12-02&amp;start=2026-12-02T18%3A00%3A00.000Z"');
  // The address only picks among the person's own bookings, and says nothing of its own.
  seedBooking(lab.t, lab.t.user("Person B").user.id, start + 2 * HOUR, start + 3 * HOUR);
  for (const other of [new Date(start + 2 * HOUR).toISOString(), "<b>", ""]) {
    await browser.go(`/book?day=2026-12-02&done=booked&start=${encodeURIComponent(other)}`);
    expect(browser.text()).not.toContain("Booked");
    expect(browser.html()).toContain('action="/book/book"');
  }
  expect(lab.t.ctx.db.all("SELECT 1 FROM bookings WHERE owner_user_id = ?", user.id)).toHaveLength(1);
});

test("a booking whose time has come says until when to start it, and one that was missed says so for a day", async () => {
  const { browser, user } = await signedIn();
  expect(browser.text()).toContain("When it starts, open IRL Agent and press I'm here within 5 minutes, or you lose it.");
  const now = lab.t.clock.now();
  for (const i of [1, 26, 50, 74]) seedBooking(lab.t, user.id, now + i * HOUR, now + (i + 1) * HOUR);
  lab.t.clock.advance(HOUR + 60_000);
  await flush();
  await browser.go("/book");
  expect(browser.text()).toContain("Tue 1 10:00 AM to 11:00 AM Started. Open IRL Agent and press I'm here by 10:05 AM, or you lose it. Cancel");
  lab.t.clock.advance(5 * 60_000);
  await flush();
  await browser.go("/book");
  expect(browser.text().match(/Tue 1 10:00 AM to 11:00 AM Missed\. It was not started in time\./g)).toHaveLength(1);
  // It has no Cancel, and the fold hides only what lies ahead.
  expect(browser.html().match(/action="\/book\/cancel"/g)).toHaveLength(3);
  expect(browser.html().indexOf("Missed.")).toBeLessThan(browser.html().indexOf('class="more"'));
});

test("a day without a free time is full, and one where only the person's own hours are used is not", async () => {
  const { browser, user } = await signedIn();
  const midnight = Date.parse("2026-12-02T06:00:00Z");
  seedBooking(lab.t, user.id, midnight, midnight + 5 * HOUR);
  seedBooking(lab.t, lab.t.user("Person B").user.id, midnight + 24 * HOUR, midnight + 48 * HOUR);
  await browser.go("/book?day=2026-12-02");
  expect(browser.text()).toContain("Wed 2 0 h left Thu 3 full Fri 4 Sat 5");
  expect(browser.text()).toContain("You have used all of your hours on this day. Choose another day.");
  await browser.go("/book?day=2026-12-03");
  expect(browser.text()).toContain("No free time is left on this day. Choose another day.");
});

test("the time that is too close to now is marked on the rule, and the rule is named on that day only", async () => {
  const { browser } = await signedIn();
  expect(browser.html()).toMatch(/<div class="gone s0 e2"><span>Too late to book<\/span><\/div>/);
  expect(browser.text()).toContain("Bookings start at least 30 minutes from now.");
  await browser.go("/book?day=2026-12-02");
  expect(browser.html()).not.toContain('class="gone');
  expect(browser.text()).not.toContain("at least 30 minutes");
});

test("an end on the next day is short enough for its field", async () => {
  const { browser } = await signedIn();
  await browser.go(`/book?day=2026-12-02&start=2026-12-03T05:00:00.000Z`);
  expect(browser.html()).toMatch(/selected>Thu 12:00 AM<\/option>/);
  expect(browser.html()).toContain("<b>11:00 PM to Thu 12:00 AM</b>");
});

test("Try again keeps the day and the choices, and nothing else of the address", async () => {
  const { browser } = await signedIn();
  link!.stop();
  lab.t.clock.advance(60_000);
  await flush();
  await browser.go("/book?day=2026-12-03");
  expect(browser.html()).toContain('href="/book?day=2026-12-03">Try again');
  await browser.go("/book?day=2026-12-03&other=1");
  expect(browser.html()).toContain('href="/book?day=2026-12-03">Try again');
  await browser.go('/book?day=2026-12-03"><b>');
  expect(browser.html()).toContain('href="/book">Try again');
});

test("an outage while a person books keeps the time and the project", async () => {
  const { browser } = await signedIn();
  lab.t.ctx.db.run("INSERT INTO projects (name, active, created_at) VALUES ('Robot arm', 1, 0)");
  await browser.go("/book?day=2026-12-02");
  link!.stop();
  lab.t.clock.advance(60_000);
  await flush();
  expect((await browser.submit("book", { start: "2026-12-02T20:00:00.000Z", end: "2026-12-02T22:30:00.000Z", project: "1" })).status).toBe(503);
  link = lab.connect();
  await flush();
  await browser.go(/class="again" href="([^"]+)"/.exec(browser.html())![1]!.replaceAll("&amp;", "&"));
  expect(browser.html()).toContain("<b>2:00 PM to 4:30 PM</b>");
  expect(browser.html()).toContain('<option value="1" selected>Robot arm');
});

test("a day with less than one step of the person's time left does not say that all of it is used", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  const b = seedBooking(lab.t, user.id, now - 6 * HOUR, now - HOUR, "completed");
  lab.t.ctx.db.run("UPDATE bookings SET state = 'released', ended_at = end_at - 480000 WHERE id = ?", b.id);
  await browser.go("/book?day=2026-12-01");
  expect(browser.text()).toContain("You have 8 minutes left to book on this day.");
  expect(browser.text()).toContain("Too little of your time is left on this day. Choose another day.");
  expect(browser.text()).not.toContain("You have used all");
});

test("a confirmation says how to start the booking, and is not repeated once the booking was missed", async () => {
  const { browser } = await signedIn();
  const start = new Date(lab.t.clock.now() + HOUR).toISOString();
  await browser.submit("book", { start, end: new Date(Date.parse(start) + HOUR).toISOString() });
  expect(browser.text()).toMatch(/Booked: Tue 1, 10:00 AM to 11:00 AM When it starts, open IRL Agent and press I'm here within 5 minutes, or you lose it\. Book another time/);
  lab.t.clock.advance(HOUR + 6 * 60_000);
  await flush();
  await browser.go(`/book?day=2026-12-01&start=${encodeURIComponent(start)}&done=booked`);
  expect(browser.text()).toContain("Missed. It was not started in time.");
  expect(browser.text()).not.toContain("Booked");
});

test("missed bookings take no place of the ones that are coming, and only the latest stands beside the fold", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  for (const i of [-3, -2]) seedBooking(lab.t, user.id, now + i * HOUR, now + (i + 1) * HOUR, "no_show");
  lab.t.ctx.db.run("UPDATE bookings SET ended_at = start_at + 300000");
  // The first waits to be started.
  for (const i of [0, 24, 48]) seedBooking(lab.t, user.id, now + i * HOUR, now + (i + 1) * HOUR);
  await browser.go("/book");
  const list = browser.text().split("Your bookings")[1]!.split("Tue, Dec 1")[0]!;
  const order = ["Tue 1 9:00 AM to 10:00 AM Started.", "Wed 2 9:00 AM", "Tue 1 7:00 AM to 8:00 AM Missed.", "2 more", "Thu 3 9:00 AM", "Tue 1 6:00 AM to 7:00 AM Missed."].map((x) => list.indexOf(x));
  expect(order).not.toContain(-1);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
});

test("a booking that someone else cancelled says so for a day, and one that the person cancelled does not", async () => {
  const { browser, user } = await signedIn();
  const now = lab.t.clock.now();
  const [byAdmin, byOwner] = [3, 6].map((i) => seedBooking(lab.t, user.id, now + (24 + i) * HOUR, now + (25 + i) * HOUR));
  seedBooking(lab.t, user.id, now + 50 * HOUR, now + 51 * HOUR);
  const admin = seedUser(lab.t.ctx, { displayName: "Person B", studentId: "7000099", role: "admin" });
  const { scheduler } = lab.t.sharing;
  scheduler.cancelBooking(byAdmin!.id, { kind: "admin", userId: admin.id });
  scheduler.cancelBooking(byOwner!.id, { kind: "owner", userId: user.id });
  scheduler.addBlock({ startAt: now + 50 * HOUR, endAt: now + 51 * HOUR }, { kind: "user", userId: admin.id, deviceId: null });
  await browser.go("/book");
  expect(browser.text()).toContain("Wed 2 12:00 PM to 1:00 PM Cancelled by an admin.");
  expect(browser.text()).toContain("Thu 3 11:00 AM to 12:00 PM Cancelled for maintenance.");
  expect(browser.text()).not.toContain("3:00 PM to 4:00 PM");
  expect(browser.html()).not.toContain('action="/book/cancel"');
  lab.t.clock.advance(24 * HOUR);
  await flush();
  await browser.go("/book");
  expect(browser.text()).toContain("You have no bookings coming up.");
});

test("a page without the start rule and the deadline names neither", async () => {
  const { user, device } = await signedIn();
  const now = lab.t.clock.now();
  seedBooking(lab.t, user.id, now, now + HOUR);
  const view = answerAsk(lab.t.ctx, { type: "view", session: signInBrowser(lab.t.ctx, lab.code(device.id))! });
  if (view.type !== "view") throw new Error(view.type);
  const draw = async (v: typeof view) => String(await bookingPage("/book", v, { chosen: {} }));
  expect(await draw(view)).toContain("by 9:05 AM, or you lose it.");
  // While an outage holds the timer.
  const held = await draw({ ...view, start_by: null });
  expect(held).toContain("Started. Open IRL Agent and press I'm here to begin.");
  expect(held).toContain("within 5 minutes");
  const { start_by: _, ...old } = view;
  const { no_show_minutes: __, ...rules } = view.calendar.rules;
  expect(await draw({ ...old, calendar: { ...view.calendar, rules } })).not.toMatch(/lose it|undefined|NaN/);
});

test("steps that do not begin on a quarter hour are not covered by the time that is too late to book", async () => {
  lab.t.ctx.settings.set("booking.step_minutes", 20, { kind: "setup" });
  const { browser } = await signedIn();
  // The first start is 9:40 AM.
  expect(browser.html()).toMatch(/id="start"[^>]*><option[^>]*>9:40 AM/);
  expect(browser.html()).toContain('class="gone s0 e2"');
});

test("on a phone the start rule is left out of the form only", () => {
  expect(STYLE_CSS).toContain("@media (max-width: 47.99rem) { .book form + .note { display: none; } }");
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

/** The page of December 2 in a lab with `capacity` seats, with bookings as [name, first hour, last hour] on the lab's clock. */
function seatsPage(capacity: number | undefined, booked: Array<[name: string, from: number, to: number]>, chosen: { start?: string } = {}) {
  const person = lab.t.user("Viewer");
  const view = answerAsk(lab.t.ctx, { type: "view", session: signInBrowser(lab.t.ctx, lab.code(person.device.id))! });
  if (view.type !== "view") throw new Error(view.type);
  const bookings = booked.map(([name, from, to], i) => ({
    id: i + 1, owner: { display_name: name }, yours: name === "Viewer", start_at: at(from), end_at: at(to), state: "scheduled", project: null, end_reason: null, ended_at: null,
  })); // prettier-ignore
  const calendar = { ...view.calendar, bookings, rules: { ...view.calendar.rules, capacity } } as unknown as typeof view.calendar;
  const own = { ...view.own, bookings: bookings.filter((b) => b.yours) } as unknown as typeof view.own;
  return String(bookingPage("/book", { ...view, calendar, own }, { chosen: { day: "2026-12-02", ...chosen } }));
}
const at = (hour: number) => new Date(Date.parse("2026-12-02T06:00:00Z") + hour * HOUR).toISOString();
const bands = (html: string) => [.../<ol class="taken.*?<\/ol>/s.exec(html)![0].matchAll(/<li class="([^"]*)"><b>(?:<bdi>)?([^<]*)/g)].map((m) => [m[2], m[1]]);
const slotAt = (html: string, hour: number) => html.includes(`data-start="${at(hour)}"`);
const SEATS = "people can use the machine at the same time.";

test("with several seats, bookings that overlap stand side by side, and a lane is used again when it is free", () => {
  const html = seatsPage(4, [["Person A", 9, 12], ["Person B", 10, 11], ["Person C", 10, 13], ["Person D", 11, 12], ["Viewer", 12, 13]]);
  expect(html).toContain('<div class="rule lanes n4"');
  expect(bands(html)).toEqual([
    ["Person A", "s36 e48 l1"],
    ["Person B", "s40 e44 l2"],
    ["Person C", "s40 e52 l3"],
    ["Person D", "s44 e48 l2"],
    ["You", "s48 e52 yours l1"],
  ]);
  expect(html).toContain("Up to 4 people can use the machine at the same time. A time is full only when all 4 seats are booked. Times are in");
  for (const c of ["n4 .taken", "l4"]) expect(STYLE_CSS).toContain(`.${c}`);
});

test("a time with a free seat can be tapped, and one whose seats are all booked cannot", () => {
  const two: Array<[string, number, number]> = [["Person A", 9, 12], ["Person B", 10, 11]];
  const html = seatsPage(2, two);
  expect([9, 9.75, 10, 10.75, 11].map((h) => slotAt(html, h))).toEqual([true, true, false, false, true]);
  // The bands lie over the links and let the tap through.
  expect(STYLE_CSS).toContain(".taken { pointer-events: none; }");
  expect(seatsPage(2, two, { start: at(9) })).toMatch(/<div class="pick s36 e40"><b>9:00 AM to 10:00 AM<\/b>/);
  const four = seatsPage(4, two);
  expect(slotAt(four, 10)).toBe(true);
});

test("a day is full only when every seat is booked all day", () => {
  const all = (name: string): [string, number, number] => [name, 0, 24];
  const none = seatsPage(2, [all("Person A"), all("Person B")]);
  expect(none).toMatch(/class="full"[^>]*><span>Wed/);
  expect(none).toContain("No free time is left on this day.");
  const free = seatsPage(2, [all("Person A")]);
  expect(free).not.toContain('class="full"');
  expect(free).toContain('action="/book/book"');
  expect(seatsPage(2, [])).toContain("Nothing is booked yet.");
});

test("with one seat, or a service that names none, the ruler has no lanes and the page says nothing of seats", () => {
  const [one, none] = [1, undefined].map((capacity) => seatsPage(capacity, [["Person A", 9, 12]]));
  expect(bands(one!)).toEqual([["Person A", "s36 e48"]]);
  expect(slotAt(one!, 10)).toBe(false);
  for (const html of [one!, none!]) {
    expect(html).toContain('<div class="rule" data-');
    expect(html).not.toContain(SEATS);
  }
});
