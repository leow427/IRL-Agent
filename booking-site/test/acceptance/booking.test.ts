import { afterEach, beforeEach, expect, test } from "bun:test";
import { removeDevice } from "../../../service/src/identity/devices";
import { seedDevice, seedUser } from "../../../service/test/support/harness";
import { seedBooking } from "../../../service/test/support/sharing-harness";
import { flush } from "../../../service/test/support/wait";
import { ANSWER_WAIT_MS } from "../../src/relay";
import { createBrowser, createLab, type Lab } from "../support";

const HOUR = 3_600_000;
let lab: Lab;
let link: { stop(): void };
beforeEach(() => {
  lab = createLab();
  link = lab.connect();
});
afterEach(() => {
  link.stop();
  lab.t.cleanup();
});

async function signedIn(name: string) {
  const person = lab.t.user(name);
  const browser = createBrowser(lab);
  await browser.go("/book");
  expect((await browser.submit("sign-in", { code: lab.code(person.device.id) })).status).toBe(200);
  return { ...person, browser };
}
const bookings = () => lab.t.ctx.db.all<{ owner_user_id: number; start_at: number; end_at: number; state: string }>("SELECT owner_user_id, start_at, end_at, state FROM bookings ORDER BY id");

test("a person signs in with a code, books a time, sees it, cancels it and signs out", async () => {
  const { browser, user } = await signedIn("Person A");
  expect(browser.text()).toContain("Person A");
  expect(browser.text()).toContain("You have no bookings coming up.");
  const start = lab.t.clock.now() + 2 * HOUR;
  await browser.submit("book", { start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() });
  expect(bookings()).toEqual([{ owner_user_id: user.id, start_at: start, end_at: start + HOUR, state: "scheduled" }]);
  expect(browser.text()).toContain("Booked: Tue 1, 11:00 AM to 12:00 PM");
  // The clock of the tests starts at 9:00 AM in the lab.
  expect(browser.text()).toContain("You 11:00 AM to 12:00 PM");
  await browser.submit("cancel");
  expect(browser.text()).toContain("Your booking is cancelled.");
  expect(bookings()[0]!.state).toBe("cancelled");
  await browser.submit("sign-out");
  expect(browser.cookie()).toBe("");
  expect(browser.text()).toContain("type /browser");
});

test("a person signs in with only a student ID, without any laptop, and books", async () => {
  const user = seedUser(lab.t.ctx, { displayName: "Person A", studentId: "0000001" });
  const browser = createBrowser(lab);
  await browser.go("/book");
  expect((await browser.submit("sign-in", { student_id: " 0000001 " })).status).toBe(200);
  expect(browser.text()).toContain("Person A");
  const start = lab.t.clock.now() + 2 * HOUR;
  await browser.submit("book", { start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() });
  expect(bookings()).toEqual([{ owner_user_id: user.id, start_at: start, end_at: start + HOUR, state: "scheduled" }]);
  await browser.submit("sign-out");
  expect(browser.cookie()).toBe("");
});

test("an admin's student ID is enough too, because the page has no admin functions", async () => {
  seedUser(lab.t.ctx, { displayName: "Person A", studentId: "0000001", role: "admin" });
  const browser = createBrowser(lab);
  await browser.go("/book");
  expect((await browser.submit("sign-in", { student_id: "0000001" })).status).toBe(200);
  expect(browser.text()).toContain("Person A");
});

test("a student ID that nobody has, and that of a person who wants codes, get the same page and sign nobody in", async () => {
  const user = seedUser(lab.t.ctx, { displayName: "Person A", studentId: "7000001", requireCode: true });
  const { device } = seedDevice(lab.t.ctx, user.id);
  const pages = [];
  for (const student_id of ["7000001", "7000002"]) {
    const browser = createBrowser(lab);
    await browser.go("/book");
    expect((await browser.submit("sign-in", { student_id })).status).toBe(401);
    expect(browser.cookie()).toBe("");
    expect(browser.text()).toContain("That student ID does not work here.");
    expect(browser.html()).not.toContain(student_id);
    pages.push(browser.html());
  }
  expect(pages[0]).toBe(pages[1]!);
  // A code still signs in.
  const browser = createBrowser(lab);
  await browser.go("/book");
  expect((await browser.submit("sign-in", { code: lab.code(device.id) })).status).toBe(200);
});

test("two people cannot book the same time: the second sees who has it, and keeps the page", async () => {
  const [a, b] = [await signedIn("Person A"), await signedIn("Person B")];
  const start = lab.t.clock.now() + 2 * HOUR;
  const time = { start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() };
  await a.browser.submit("book", time);
  const refused = await b.browser.submit("book", time);
  expect(refused.status).toBe(409);
  expect(b.browser.text()).toContain("That time overlaps another booking. Nothing was booked.");
  expect(b.browser.text()).toContain("Person A 11:00 AM to 12:00 PM");
  expect(bookings()).toHaveLength(1);
});

test("a person cannot cancel another's booking, even with its number", async () => {
  const [a, b] = [await signedIn("Person A"), await signedIn("Person B")];
  const mine = seedBooking(lab.t, b.user.id, lab.t.clock.now() + 5 * HOUR, lab.t.clock.now() + 6 * HOUR);
  const theirs = seedBooking(lab.t, a.user.id, lab.t.clock.now() + 2 * HOUR, lab.t.clock.now() + 3 * HOUR);
  await b.browser.go("/book");
  expect((await b.browser.submit("cancel", { id: String(theirs.id) })).status).toBe(409);
  expect(bookings().map((x) => x.state)).toEqual(["scheduled", "scheduled"]);
  await b.browser.submit("cancel", { id: String(mine.id) });
  expect(bookings().map((x) => x.state)).toEqual(["cancelled", "scheduled"]);
});

test("a wrong or used code signs nobody in, and a removed laptop takes its browser with it", async () => {
  const person = lab.t.user("Person A");
  const code = lab.code(person.device.id);
  const [first, second] = [createBrowser(lab), createBrowser(lab)];
  for (const b of [first, second]) await b.go("/book");
  await first.submit("sign-in", { code });
  for (const bad of [code, "nothing", ""]) {
    expect((await second.submit("sign-in", { code: bad })).status).toBe(401);
    expect(second.cookie()).toBe("");
    expect(second.text()).toContain("That code does not work.");
  }
  removeDevice(lab.t.ctx, person.device.id, { kind: "setup" });
  expect((await first.go("/book")).status).toBe(401);
  expect(first.cookie()).toBe("");
  expect(first.text()).toContain("This browser is no longer signed in.");
});

test("with the workstation off, the page says so, changes nothing and keeps the person signed in", async () => {
  const { browser } = await signedIn("Person A");
  const signedInAs = browser.cookie();
  link.stop();
  await flush();
  // The page from before is still on the person's screen.
  const pending = browser.submit("book");
  // The site first waits for the workstation to come back.
  for (let i = 0; i < 4; i++) {
    await flush();
    lab.t.clock.advance(ANSWER_WAIT_MS);
  }
  expect((await pending).status).toBe(503);
  expect(browser.text()).toContain("cannot be reached right now, so nothing was changed");
  expect(browser.cookie()).toBe(signedInAs);
  link = lab.connect();
  await flush();
  expect(bookings()).toEqual([]);
  expect((await browser.go("/book")).status).toBe(200);
});
