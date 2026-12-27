import { afterEach, beforeEach, expect, test } from "bun:test";
import { dashboardPage } from "../../src/dashboard/page";
import { dashboardData, type DashboardData } from "../../src/stats/dashboard";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-19T18:00Z"); // noon in the lab, America/Chicago
const TOGETHER = "Several people can use the machine at the same time.";
let t: SharingTestContext;
beforeEach(() => void (t = createSharingTestContext({ start: NOW })));
afterEach(() => t.cleanup());

/** What a reader sees of the page, on one line. */
async function text(change: (d: DashboardData) => void): Promise<string> {
  const d = dashboardData(t.ctx, { period: "this-month", week: null });
  change(d);
  return String(await dashboardPage(d, "Viewer")).replace(/<svg.*?<\/svg>/gs, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}
const holder = (name: string, hoursAgo: number, ...projects: string[]) => ({ name, since: NOW - hoursAgo * HOUR, projects });

test("with several seats, Now counts them and names everyone who has one", async () => {
  const page = await text((d) => {
    d.capacity = 4;
    d.current = holder("Person A", 2, "Robot arm", "Laser");
    d.alsoCurrent = [holder("Person B", 1)];
  });
  expect(page).toContain("Now 2 of 4 seats in use Person A since 10:00 AM Robot arm , Laser Person B since 11:00 AM Next");
  expect(await text((d) => void (d.capacity = 4))).toContain("Now Nobody is using the machine. Next");
});

test("with one seat, Now names the holder alone, and everyone who still has a turn after seats were taken away", async () => {
  expect(await text((d) => void (d.current = holder("Person A", 2)))).toContain("Now Person A since 10:00 AM Next");
  const three = (capacity: number) => text((d) => void Object.assign(d, { capacity, current: holder("Person A", 3), alsoCurrent: [holder("Person B", 2), holder("Person C", 1)] }));
  for (const capacity of [1, 2]) expect(await three(capacity)).toContain("Now Person A since 9:00 AM Person B since 10:00 AM Person C since 11:00 AM Next");
});

test("the notes say how people who overlap are counted only when that can happen", async () => {
  const figures = (capacity: number, machineHours: number) =>
    text((d) => {
      d.capacity = capacity;
      d.use = { ...d.use, people: 2, heldMs: machineHours * HOUR };
      d.byPerson = [{ name: "Person A", heldMs: 3 * HOUR }, { name: "Person B", heldMs: 2 * HOUR }];
      d.byProject = [{ name: "Robot arm", busyMs: HOUR }];
    });
  const one = await figures(1, 5);
  expect(one).toContain("Machine time counts only while the model was working on an answer. Hours by person count the whole time that a person had the machine.");
  expect(one).not.toContain(TOGETHER);
  // Several seats now, or turns from before the seats were taken away.
  for (const page of [await figures(4, 5), await figures(1, 3)]) {
    expect(page).toContain("working on an answer. Answers to several people at the same time each count in full. Hours by person");
    expect(page).toContain(`${TOGETHER} The hours of use above count that time once, so the hours by person can add up to more.`);
  }
});
