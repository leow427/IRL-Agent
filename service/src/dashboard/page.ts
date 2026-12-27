import { html } from "hono/html";
import { dateFormat } from "../clock";
import { formatDuration as duration, formatLocalTime, localDayOf } from "../scheduler/lab-time";
import type { DashboardData, DashboardPeriod } from "../stats/dashboard";
import { busiestTimes, dayRange, hourChart, hoursCell, hoursOf, hoursText, meter, weekChart, weekLabel } from "./charts";
import { nameText } from "./layout";

/** The control's label, and the period inside a sentence. */
const PERIODS: Record<DashboardPeriod, { label: string; words: string }> = {
  "this-month": { label: "This month", words: "this month" },
  "last-month": { label: "Last month", words: "last month" },
  "90d": { label: "Last 90 days", words: "in the last 90 days" },
  "365d": { label: "Last year", words: "in the last year" },
};
/** The most weeks that show as a table alone. More of them show as charts, with the table folded. */
const OPEN_WEEKS = 14;
const LONG_DAY = { month: "long", day: "numeric", year: "numeric" } as const;
const NO_RECORDS = html`<p>There are no records of this period.</p>`;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** A key figure of an answer. */
const key = (text: string) => html`<strong>${text}</strong>`;
const keyList = (items: string[]) => items.map((item, i) => html`${i === 0 ? "" : i === items.length - 1 ? " and " : ", "}${key(item)}`);
const names = (list: string[]) => list.map((name, i) => html`${i > 0 ? ", " : ""}${nameText(name)}`);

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

/** Hours for each row, with a meter against the highest one. `people` adds a column of its own. */
function hoursTable(first: string, rows: Array<{ label: unknown; ms: number; people?: number }>, { caption = "", kind = "" } = {}) {
  const most = Math.max(...rows.map((r) => r.ms));
  const people = rows[0]?.people !== undefined;
  return html`<table${kind && html` class="${kind}"`}>${caption && html`<caption>${caption}</caption>`}
<thead><tr><th scope="col">${first}</th><td class="m" aria-hidden="true"></td><th scope="col" class="n">Hours</th>${people ? html`<th scope="col" class="n">People</th>` : ""}</tr></thead>
<tbody>${rows.map(
    (r) => html`<tr><th scope="row">${r.label}</th><td class="m" aria-hidden="true">${meter(r.ms, most)}</td><td class="n">${hoursCell(r.ms)}</td>${people ? html`<td class="n">${r.people}</td>` : ""}</tr>`,
  )}</tbody>
</table>`;
}

/** The managers' dashboard inside the shell of layout.ts: the five questions of the design, in its order (PA-239). */
export function dashboardPage(d: DashboardData, viewer: string) {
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
    const numbers = hoursTable("Week", weeks.map((w) => ({ label: weekLabel(w.from, w.to, tz), ms: w.heldMs, people: w.people })), { kind: "weeks" });
    return weeks.length <= OPEN_WEEKS ? numbers : html`${weekChart(weeks, tz)}
<details><summary>The numbers for each week</summary>
${numbers}
</details>`;
  };

  const holders = d.current ? [d.current, ...d.alsoCurrent] : [];
  // More turns than seats can be open after an admin took seats away, and "3 of 2" would read as a mistake.
  const seats = d.capacity > 1 && holders.length <= d.capacity ? html`<p>${holders.length} of ${d.capacity} seats in use</p>` : "";
  const status = () => html`<aside class="status" aria-label="The machine now">
<div><h2>Now</h2>${
    holders.length > 0
      ? html`${seats}${holders.map((h) => html`<p class="name live">${nameText(h.name)}</p><p>since ${timeToday(h.since)}</p>${h.projects.length > 0 ? html`<p>${names(h.projects)}</p>` : ""}`)}`
      : html`<p>Nobody is using the machine.</p>`
  }</div>
<div><h2>Next</h2>${
    d.next
      ? html`<p class="name">${nameText(d.next.name)}</p><p>${timeToday(d.next.startAt)}</p>${d.next.project === null ? "" : html`<p>${nameText(d.next.project)}</p>`}`
      : html`<p>Nothing is booked.</p>`
  }</div>
<p class="viewer">Signed in as ${nameText(viewer)}.</p>
</aside>`;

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
      if (t.endedAt === null) return html`<span class="open">now</span>`;
      return localDayOf(t.endedAt, tz) === localDayOf(t.startedAt, tz) ? time(t.endedAt) : `${time(t.endedAt)} ${dayText(t.endedAt)}`;
    };
    return [...Map.groupBy(turns, (t) => localDayOf(t.startedAt, tz)).values()].map(
      (day) => html`<div class="day"><h4>${dayText(day[0]!.startedAt)}</h4>
<ul class="turns">${day.map((t) => html`<li><span class="time">${time(t.startedAt)} - ${end(t)}</span> <span class="who">${nameText(t.name)}</span> <span class="for${t.purpose === "projects" ? "" : " none"}">${purpose(t)}</span></li>`)}</ul></div>`,
    );
  };

  const who = () => {
    const { from, to, previous, next } = d.week;
    const link = (week: string | null, label: string) => week && html`<a href="/dashboard?period=${d.period.id}&amp;week=${week}#week">${label}</a> `;
    const totals = [
      d.byPerson.length > 0 ? hoursTable("Person", d.byPerson.map((p) => ({ label: nameText(p.name), ms: p.heldMs })), { caption: `Hours by person ${words}` }) : "",
      d.byProject.length > 0
        ? hoursTable("Project", d.byProject.map((p) => ({ label: p.name === null ? html`<span class="none">No project given</span>` : nameText(p.name), ms: p.busyMs })), { caption: `Machine time by project ${words}`, kind: "busy" })
        : "",
    ].filter((t) => t !== "");
    // Also when the seats are back to one and the period holds turns from before.
    const together = d.capacity > 1 || d.byPerson.reduce((sum, p) => sum + p.heldMs, 0) > d.use.heldMs;
    return html`<div class="week"><h3 id="week">Week of ${dayRange(from, to, tz, { month: "short", day: "numeric", year: sameYear(from) ? undefined : "numeric" })}</h3>
${previous || next ? html`<nav aria-label="Week">${link(previous, "Week before")}${link(next, "Week after")}</nav>` : ""}</div>
${weekTurns()}
${totals.length > 0 ? html`<div class="pair">${totals.map((t) => html`<div>${t}</div>`)}</div>` : ""}
${d.byProject.length > 0 ? html`<p class="note">Machine time counts only while the model was working on an answer. ${together ? "Answers to several people at the same time each count in full. " : ""}Hours by person count the whole time that a person had the machine.</p>` : ""}${
      together && d.byPerson.length > 0 ? html`<p class="note">Several people can use the machine at the same time. The hours of use above count that time once, so the hours by person can add up to more.</p>` : ""
    }`;
  };

  const enough = () => {
    if (unrecorded) return NO_RECORDS;
    const { waits, medianMs, longestMs, noShows, hours } = d.enough;
    const waited = () => {
      if (waits === 1) return html`Someone waited in line ${key("once")} before they got the machine, for ${key(duration(longestMs!))}.`;
      if (waits > 1) return html`People waited in line ${key(`${waits} times`)} before they got the machine. The typical wait was ${key(duration(medianMs!))}, and the longest was ${key(duration(longestMs!))}.`;
      return used ? "Nobody who used the machine had to wait in line for it." : "Nobody used the machine, so there are no waits to show.";
    };
    const times = busiestTimes(hours);
    const busiest = times[0] === "midnight to midnight" ? "The machine was used equally at every hour of the day." : html`The busiest ${times.length === 1 ? "time of day was" : "times of day were"} ${keyList(times)}.`;
    return html`<p>${waited()}</p>
<p>${noShows === 0 ? "No booking was missed." : html`${key(count(noShows, "booking"))} ${noShows === 1 ? "was" : "were"} missed: the person did not come.`}</p>
${times.length > 0 ? html`<p>${busiest}</p>${hourChart(hours)}` : ""}`;
  };

  const worth = () => {
    const { tokens, serviceCost, electricityCost, coveredPct } = d.worth;
    if (serviceCost === null && electricityCost === null) return html`<p>No prices are set. An admin can set them on the Settings screen.</p>`;
    const amount = tokens.toLocaleString("en-US", { notation: "compact", compactDisplay: "long", maximumFractionDigits: 1 });
    const unknownWork = unrecorded && tokens === 0;
    const unknownPower = coveredPct === 0;
    const sum = (amount: number) => html`<dd class="sum">${key(dollars(amount))}</dd>`;
    return html`<dl>${
      serviceCost === null
        ? ""
        : html`<div><dt>The same work on a paid service</dt>${unknownWork ? html`<dd>There are no records of this period.</dd>` : sum(serviceCost)}
${unknownWork ? "" : html`<dd class="note">This is an estimate: the amount of text that the model read and wrote (${amount} ${tokens === 1 ? "token" : "tokens"}), at the price that an admin set.</dd>`}</div>`
    }${
      electricityCost === null
        ? ""
        : html`<div><dt>Electricity of the graphics card</dt>${unknownPower ? html`<dd>No power readings in this period.</dd>` : sum(electricityCost)}
${unknownPower
  ? ""
  : html`<dd class="note">This is an estimate: the power that the card drew, at the price that an admin set. It counts all day, whether the machine is used or not. The rest of the computer is not counted.${
      coveredPct < 95 ? ` Power was recorded for ${coveredPct < 1 ? "less than 1" : Math.floor(coveredPct)} percent of this period. The rest of the period is not in this amount.` : ""
    }</dd>`}</div>`
    }</dl>`;
  };

  const reliability = () => {
    const { requests, errors, countedFrom, offlineMs } = d.reliability;
    if (unrecorded && requests === 0 && offlineMs === 0) return NO_RECORDS;
    const share = requests === 1 ? `The only request ${errors === 1 ? "failed" : "did not fail"}.` : html`${key(percent(errors, requests))} of ${count(requests, "request")} failed.`;
    const failed = () => {
      if (countedFrom === null) return requests === 0 ? "No requests in this period." : share;
      if (countedFrom >= d.period.to) return "Requests are kept for a limited time, and none from this period are left.";
      if (requests === 0) return `No requests since ${longDay(countedFrom)}. Requests are kept for a limited time, so earlier ones are not counted.`;
      return html`${share} Requests are kept for a limited time. This counts those since ${longDay(countedFrom)}.`;
    };
    return html`<p>${failed()}</p>
<p>${offlineMs === 0 ? "The machine was not offline." : html`The machine was offline for ${key(duration(offlineMs))}.`}</p>`;
  };

  return html`<nav class="periods" aria-label="Period">${Object.entries(PERIODS).map(
    ([id, { label }]) => html`<a href="/dashboard?period=${id}"${id === d.period.id ? html` aria-current="page"` : ""}>${label}</a> `,
  )}<button type="button" id="print" hidden>Print</button></nav>
<p class="top">${top()}</p>
<p class="note">${dayRange(d.period.from, d.period.to, tz, LONG_DAY)}. Times are in the lab's time zone.${d.recordsFrom === null ? "" : ` Records begin on ${longDay(d.recordsFrom)}.`}</p>
${status()}
${section("Is it being used?", use())}
${section("Who, when and for what?", who())}
${section("Is one machine enough?", enough())}
${section("Is it worth it?", worth())}
${section("Does it work?", reliability())}`;
}
