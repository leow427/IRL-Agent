import { html } from "hono/html";
import { dateFormat } from "../clock";
import { formatLocalTime, localDayOf } from "../scheduler/lab-time";
import type { DashboardData, DashboardPeriod } from "../stats/dashboard";
import { busiestTimes, dayRange, hourChart, hoursCell, hoursOf, hoursText, weekChart, weekLabel } from "./charts";
import { nameText } from "./layout";

/** The control's label, and the period inside a sentence. */
const PERIODS: Record<DashboardPeriod, { label: string; words: string }> = {
  "this-month": { label: "This month", words: "this month" },
  "last-month": { label: "Last month", words: "last month" },
  "90d": { label: "Last 90 days", words: "in the last 90 days" },
  "365d": { label: "Last year", words: "in the last year" },
};
/** The most weeks whose numbers stand open beside the chart. A year's stay folded. */
const OPEN_WEEKS = 14;
const LONG_DAY = { month: "long", day: "numeric", year: "numeric" } as const;
const NO_RECORDS = html`<p>There are no records of this period.</p>`;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const andList = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const names = (list: string[]) => list.map((name, i) => html`${i > 0 ? ", " : ""}${nameText(name)}`);

/** "1 hour 5 minutes", and from a day on "1 day 3 hours". */
function duration(ms: number): string {
  if (ms < 60_000) return "less than a minute";
  const minutes = Math.round(ms / 60_000);
  const [big, small, size] = minutes < 1440 ? ["hour", "minute", 60] : ["day", "hour", 24];
  const total = size === 60 ? minutes : Math.round(minutes / 60);
  const parts = [[Math.floor(total / size), big], [total % size, small]] as Array<[number, string]>;
  return parts.filter(([n]) => n > 0).map(([n, word]) => count(n, word)).join(" ");
}

/** Never "0 percent" of some, nor "100 percent" of not all. */
function percent(part: number, whole: number): string {
  const p = (part / whole) * 100;
  if (part > 0 && p < 0.1) return "Less than 0.1 percent";
  if (part < whole && p > 99.9) return "More than 99.9 percent";
  return `${p.toLocaleString("en-US", { maximumFractionDigits: p < 10 || p > 99 ? 1 : 0 })} percent`;
}

const dollars = (v: number) =>
  v > 0 && v < 0.005 ? "less than $0.01" : `about ${v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: v < 10 ? 2 : 0, minimumFractionDigits: v < 10 ? 2 : 0 })}`;

const section = (title: string, body: unknown) => html`<section><h2>${title}</h2><div>${body}</div></section>`;

const table = (head: string[], rows: unknown[][]) => html`<table>
<thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead>
<tbody>${rows.map(([first, ...rest]) => html`<tr><th scope="row">${first}</th>${rest.map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody>
</table>`;

/** The managers' dashboard inside the shell of layout.ts: the five questions of the design, in its order (PA-239). */
export function dashboardPage(d: DashboardData) {
  const tz = d.timeZone;
  const { words } = PERIODS[d.period.id];
  const used = d.use.heldMs > 0;
  // The whole period is from before the records, so a zero in it says nothing.
  const unrecorded = !used && d.recordsFrom !== null && d.recordsFrom >= d.period.to;

  const sameYear = (ms: number) => localDayOf(ms, tz).slice(0, 4) === localDayOf(d.now, tz).slice(0, 4);
  const dayText = (ms: number) =>
    dateFormat(tz, { weekday: "short", month: "short", day: "numeric", year: sameYear(ms) ? undefined : "numeric" }).format(ms);
  const longDay = (ms: number) => dayRange(ms, ms, tz, LONG_DAY);
  const time = (ms: number) => formatLocalTime(ms, tz);
  const timeToday = (ms: number) => (localDayOf(ms, tz) === localDayOf(d.now, tz) ? time(ms) : `${dayText(ms)}, ${time(ms)}`);

  const top = () => {
    if (unrecorded) return `There are no records of ${words.replace(/^in /, "")}.`;
    if (!used) return `Nobody used the machine ${words}.`;
    const { before, heldMs, people } = d.use;
    const sentence = `${count(people, "person", "people")} used the machine for ${hoursOf(heldMs)} ${words}`;
    if (before === null) return `${sentence}.`;
    const [now, then] = [hoursText(heldMs), hoursText(before.heldMs)];
    const change = now === then ? "the same as" : `${heldMs > before.heldMs ? "up" : "down"} from ${before.heldMs === 0 ? "none" : then}`;
    return `${sentence}, ${change} in the ${before.days === 1 ? "day" : `${before.days} days`} before.`;
  };

  const use = () => {
    if (unrecorded) return NO_RECORDS;
    if (!used) return html`<p>Nobody used the machine in this period.</p>`;
    // A week from before the records is unknown, not a week without use.
    const weeks = d.use.weeks.filter((w) => w.heldMs > 0 || d.recordsFrom === null || w.to > d.recordsFrom);
    return html`<div class="pair">
${weekChart(weeks, tz)}
<details${weeks.length <= OPEN_WEEKS ? " open" : ""}><summary>The numbers for each week</summary>
${table(["Week", "Hours", "People"], weeks.map((w) => [weekLabel(w.from, w.to, tz), hoursCell(w.heldMs), w.people]))}
</details>
</div>`;
  };

  const weekTurns = () => {
    const { turns, from, to } = d.week;
    if (turns.length === 0) {
      // The list holds the turns that started in the week, and one from before can reach into it.
      if (d.use.weeks.some((w) => w.from === from && w.heldMs > 0)) return html`<p>No one started in this week. Someone who started earlier still had the machine.</p>`;
      return html`<p>${d.recordsFrom !== null && to <= d.recordsFrom ? "There are no records of this week." : "No one used the machine in this week."}</p>`;
    }
    const purpose = (t: (typeof turns)[number]) =>
      t.purpose === "projects" ? names(t.projects) : { none_given: "No project given", not_used: "Not used", under_way: "" }[t.purpose];
    const end = (t: (typeof turns)[number]) => {
      if (t.endedAt === null) return "now";
      return localDayOf(t.endedAt, tz) === localDayOf(t.startedAt, tz) ? time(t.endedAt) : `${time(t.endedAt)} ${dayText(t.endedAt)}`;
    };
    return [...Map.groupBy(turns, (t) => localDayOf(t.startedAt, tz)).values()].map(
      (day) => html`<h4>${dayText(day[0]!.startedAt)}</h4>
<ul class="turns">${day.map((t) => html`<li><span class="time">${time(t.startedAt)} - ${end(t)}</span> <span>${nameText(t.name)}</span> <span>${purpose(t)}</span></li>`)}</ul>`,
    );
  };

  const who = () => {
    const { from, to, previous, next } = d.week;
    const link = (week: string | null, label: string) => week && html`<a href="/dashboard?period=${d.period.id}&amp;week=${week}#week">${label}</a> `;
    return html`<p><strong>Now:</strong> ${
      d.current ? html`${nameText(d.current.name)} since ${timeToday(d.current.since)}${d.current.projects.length > 0 ? html`, ${names(d.current.projects)}` : ""}` : "nobody is using the machine."
    }</p>
<p><strong>Next:</strong> ${
      d.next ? html`${nameText(d.next.name)}, ${timeToday(d.next.startAt)}${d.next.project === null ? "" : html`, ${nameText(d.next.project)}`}` : "nothing is booked."
    }</p>
<h3 id="week">Week of ${dayRange(from, to, tz, { month: "short", day: "numeric", year: sameYear(from) ? undefined : "numeric" })}</h3>
${previous || next ? html`<nav aria-label="Week">${link(previous, "Week before")}${link(next, "Week after")}</nav>` : ""}
${weekTurns()}
<div class="pair">
${d.byPerson.length > 0 ? html`<div><h3>Hours by person ${words}</h3>${table(["Person", "Hours"], d.byPerson.map((p) => [nameText(p.name), hoursCell(p.heldMs)]))}</div>` : ""}
${d.byProject.length > 0
  ? html`<div><h3>Machine time by project ${words}</h3>${table(["Project", "Hours"], d.byProject.map((p) => [p.name === null ? "No project given" : nameText(p.name), hoursCell(p.busyMs)]))}
<p class="note">Machine time counts only while the model was working on an answer. Hours by person count the whole time that a person had the machine.</p></div>`
  : ""}
</div>`;
  };

  const enough = () => {
    if (unrecorded) return NO_RECORDS;
    const { waits, medianMs, longestMs, noShows, hours } = d.enough;
    const waited = () => {
      if (waits === 1) return `Someone waited in line once before they got the machine, for ${duration(longestMs!)}.`;
      if (waits > 1) return `People waited in line ${waits} times before they got the machine. The typical wait was ${duration(medianMs!)}, and the longest was ${duration(longestMs!)}.`;
      return used ? "Nobody who used the machine had to wait in line for it." : "Nobody used the machine, so there are no waits to show.";
    };
    const times = busiestTimes(hours);
    const busiest = times[0] === "midnight to midnight" ? "The machine was used equally at every hour of the day." : `The busiest ${times.length === 1 ? "time of day was" : "times of day were"} ${andList(times)}.`;
    return html`<p>${waited()}</p>
<p>${noShows === 0 ? "No booking was missed." : `${count(noShows, "booking was", "bookings were")} missed: the person did not come.`}</p>
${times.length > 0 ? html`<p>${busiest}</p>${hourChart(hours)}` : ""}`;
  };

  const worth = () => {
    const { tokens, serviceCost, electricityCost, coveredPct } = d.worth;
    if (serviceCost === null && electricityCost === null) return html`<p>No prices are set. An admin can set them on the Settings screen.</p>`;
    const amount = tokens.toLocaleString("en-US", { notation: "compact", compactDisplay: "long", maximumFractionDigits: 1 });
    const unknownWork = unrecorded && tokens === 0;
    const unknownPower = coveredPct === 0;
    return html`${
      serviceCost === null
        ? ""
        : html`<p><strong>The same work on a paid service:</strong> ${unknownWork ? "There are no records of this period." : dollars(serviceCost)}</p>
${unknownWork ? "" : html`<p class="note">This is an estimate: the amount of text that the model read and wrote (${amount} ${tokens === 1 ? "token" : "tokens"}), at the price that an admin set.</p>`}`
    }${
      electricityCost === null
        ? ""
        : html`<p><strong>Electricity of the graphics card:</strong> ${unknownPower ? "No power readings in this period." : dollars(electricityCost)}</p>
${unknownPower
  ? ""
  : html`<p class="note">This is an estimate: the power that the card drew, at the price that an admin set. It counts all day, whether the machine is used or not. The rest of the computer is not counted.${
      coveredPct < 95 ? ` Power was recorded for ${coveredPct < 1 ? "less than 1" : Math.floor(coveredPct)} percent of this period. The rest of the period is not in this amount.` : ""
    }</p>`}`
    }`;
  };

  const reliability = () => {
    const { requests, errors, countedFrom, offlineMs } = d.reliability;
    if (unrecorded && requests === 0 && offlineMs === 0) return NO_RECORDS;
    const share = requests === 1 ? `The only request ${errors === 1 ? "failed" : "did not fail"}.` : `${percent(errors, requests)} of ${count(requests, "request")} failed.`;
    const failed = () => {
      if (countedFrom === null) return requests === 0 ? "No requests in this period." : share;
      if (countedFrom >= d.period.to) return "Requests are kept for a limited time, and none from this period are left.";
      if (requests === 0) return `No requests since ${longDay(countedFrom)}. Requests are kept for a limited time, so earlier ones are not counted.`;
      return `${share} Requests are kept for a limited time. This counts those since ${longDay(countedFrom)}.`;
    };
    return html`<p>${failed()}</p>
<p>${offlineMs === 0 ? "The machine was not offline." : `The machine was offline for ${duration(offlineMs)}.`}</p>`;
  };

  return html`<nav class="periods" aria-label="Period">${Object.entries(PERIODS).map(
    ([id, { label }]) => html`<a href="/dashboard?period=${id}"${id === d.period.id ? html` aria-current="page"` : ""}>${label}</a> `,
  )}<button type="button" id="print" hidden>Print</button></nav>
<p class="top">${top()}</p>
<p class="note">${dayRange(d.period.from, d.period.to, tz, LONG_DAY)}. Times are in the lab's time zone.${d.recordsFrom === null ? "" : ` Records begin on ${longDay(d.recordsFrom)}.`}</p>
${section("Is it being used?", use())}
${section("Who, when and for what?", who())}
${section("Is one machine enough?", enough())}
${section("Is it worth it?", worth())}
${section("Does it work?", reliability())}`;
}
