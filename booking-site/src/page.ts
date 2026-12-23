import type { SiteView } from "@irl/shared";
import { html } from "hono/html";
import { bookingChoices, CALENDAR_SPAN_DAYS, upcoming } from "../../plugin/src/view/booking";
import { addDays, formatDay, formatLabTime, formatLocalTime, formatMonthDay, labDay, labInstant, labMinuteOfDay } from "../../plugin/src/view/time";
import { nameText } from "../../service/src/dashboard/layout";

type Html = ReturnType<typeof html>;
const MIN = 60_000;
const HOUR = 60 * MIN;
/** A row of the day's rule. Zone offsets are whole quarter hours, so on every day each hour begins on a row. */
const ROW = 15 * MIN;

/** What the person chose: from the address, or from a form that was refused. Any text can be in it. */
export type Chosen = Partial<Record<"day" | "start" | "end" | "project", string>>;

const page = (base: string, title: string, body: Html) => html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<link rel="stylesheet" href="${base}/style.css">
<script src="${base}/page.js" defer></script>
</head>
<body>
${body}
</body>
</html>
`;

const problemText = (text: string | undefined) => (text ? html`<p class="problem" role="alert">${text}</p>` : "");

export const signInPage = (base: string, problem?: string) =>
  page(
    base,
    "Sign in to book the lab's machine",
    html`<main class="plain">
<h1>Book the lab's machine</h1>
${problemText(problem)}
<p>In IRL Agent on your laptop, type <kbd>/browser</kbd>. It shows a code that signs in this browser.</p>
<form method="post" action="${base}/sign-in" class="code">
<label for="code">Code</label>
<input id="code" name="code" required maxlength="40" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false">
<button type="submit">Sign in</button>
</form>
</main>`,
  );

export const messagePage = (base: string, text: string) =>
  page(
    base,
    "Book the lab's machine",
    html`<main class="plain">
<h1>Book the lab's machine</h1>
<p role="alert">${text}</p>
<p><a class="again" href="${base || "/"}">Try again</a></p>
</main>`,
  );

/** "2 hours 15 minutes", "45 minutes". */
function hoursText(ms: number): string {
  const [h, m] = [Math.floor(ms / HOUR), Math.round((ms % HOUR) / MIN)];
  const part = (n: number, word: string) => (n === 0 ? [] : [`${n} ${word}${n === 1 ? "" : "s"}`]);
  return [...part(h, "hour"), ...part(m, "minute")].join(" ") || "no time";
}

const option = (value: string, text: string, selected: boolean, until?: number) =>
  html`<option value="${value}"${selected ? html` selected` : ""}${until === undefined ? "" : html` data-until="${until}"`}>${text}</option>`;

/** The page of one day: the asked one when it can be booked, or else the first with a free time. */
export function bookingPage(base: string, view: SiteView, over: { problem?: string; done?: string; chosen: Chosen }) {
  const { calendar, own } = view;
  const { chosen } = over;
  const { time_zone: tz, rules } = calendar;
  const now = Date.parse(view.now);
  const iso = (ms: number) => new Date(ms).toISOString();
  const choices = bookingChoices(now, tz, rules, own, calendar);
  const today = labDay(now, tz);
  const days = Array.from({ length: Math.min(rules.horizon_days, CALENDAR_SPAN_DAYS) + 1 }, (_, i) => addDays(today, i));
  const day = days.find((d) => d === chosen.day) ?? choices.days[0] ?? today;
  const noon = (d: string) => labInstant(d, 12 * 60, tz);

  // Today's rule begins at the current hour.
  const midnight = labInstant(day, 0, tz);
  const from = day === today ? now - (labMinuteOfDay(now, tz) % 60) * MIN - (now % MIN) : midnight;
  const to = labInstant(addDays(day, 1), 0, tz);
  const rows = Math.round((to - from) / ROW);
  // Outwards to whole rows: a maintenance block may begin at any minute, and its text says which.
  const place = (s: number, e: number) => `s${Math.max(0, Math.floor((s - from) / ROW))} e${Math.min(rows, Math.ceil((e - from) / ROW))}`;
  const whole = `s0 e${rows}`;
  const span = (s: number, e: number) => `${formatLabTime(s, tz, noon(day))} to ${formatLabTime(e, tz, noon(day))}`;

  const starts = choices.starts(day);
  const reach = new Map(starts.map((s) => [s, choices.ends(s)]));
  // On another day, few people want the first free time after midnight.
  const start = starts.find((s) => iso(s) === chosen.start) ?? starts.find((s) => day === today || labMinuteOfDay(s, tz) >= 9 * 60) ?? starts[0];
  const ends = start === undefined ? [] : reach.get(start)!;
  const end = ends.find((e) => iso(e) === chosen.end) ?? ends.findLast((e) => e <= start! + HOUR) ?? ends[0];
  // Every end that some start has: the script narrows them to the chosen start's, and without it the workstation refuses the rest.
  const allEnds = [...new Set([...reach.values()].flat())].sort((a, b) => a - b);

  const ticks = Array.from({ length: rows }, (_, i) => from + i * ROW).map((t, i) => {
    const m = labMinuteOfDay(t, tz);
    if (m % 60 === 0) return html`<li class="tick hour s${i}"><span>${formatLocalTime(t, tz).replace(":00", "")}</span></li>`;
    return m % rules.step_minutes === 0 ? html`<li class="tick ${m % 30 === 0 ? "half" : "step"} s${i}"></li>` : "";
  });
  const step = rules.step_minutes * MIN;
  const slots = starts.map(
    (s) => html`<a class="slot ${place(s, s + step)}" tabindex="-1" data-start="${iso(s)}" href="${base || "/"}?${new URLSearchParams({ day, start: iso(s) }).toString()}"></a>`,
  );
  const taken = [
    ...calendar.bookings.map((b) => ({ s: Date.parse(b.start_at), e: Date.parse(b.end_at), yours: b.yours, name: b.yours ? html`You` : nameText(b.owner.display_name) })),
    ...calendar.blocks.map((b) => ({ s: Date.parse(b.start_at), e: Date.parse(b.end_at), yours: false, name: html`Maintenance` })),
  ]
    .filter((x) => x.s < to && x.e > from)
    .sort((a, b) => a.s - b.s);

  const mine = upcoming(own, now);
  const left = choices.left(day);
  const longDay = `${formatDay(noon(day), tz).split(" ")[0]}, ${formatMonthDay(noon(day), tz)}`;

  return page(
    base,
    "Book the lab's machine",
    html`<header>
<h1>Book the lab's machine</h1>
<form method="post" action="${base}/sign-out"><span>${nameText(view.display_name)}</span> <button type="submit" class="quiet">Sign out</button></form>
</header>
<nav aria-label="Days"><ol class="days">${days.map((d) => {
      const [weekday, date] = formatDay(noon(d), tz).split(" ");
      const free = choices.days.includes(d);
      return html`<li><a href="${base || "/"}?day=${d}"${d === day ? html` aria-current="date"` : ""}${free ? "" : html` class="full"`}><span>${d === today ? "Today" : weekday}</span> <b>${date}</b>${free ? "" : html`<small>full</small>`}</a></li>`;
    })}</ol></nav>
<main>
${problemText(over.problem)}
${over.done ? html`<p class="done" role="status">${over.done}</p>` : ""}
<div class="columns">
<section class="day" aria-labelledby="day">
<h2 id="day">${longDay}</h2>
<p class="note">${left > 0 ? `You have ${hoursText(left)} left to book on this day.` : ""} ${taken.length === 0 ? "Nothing is booked yet." : ""} Times are in the lab's time zone, ${tz.replaceAll("_", " ")}.</p>
<div class="rule" data-from="${from}" data-rows="${rows}" data-step="${step}">
<ol class="ticks ${whole}" aria-hidden="true">${ticks}</ol>
<div class="slots ${whole}" aria-hidden="true">${slots}${start === undefined ? "" : html`<div class="pick ${place(start, end!)}"></div>`}</div>
<ol class="taken ${whole}" aria-label="Already booked">${taken.map((x) => html`<li class="${place(x.s, x.e)}${x.yours ? " yours" : ""}"><b>${x.name}</b> <span>${span(x.s, x.e)}</span></li>`)}</ol>
</div>
</section>
<div class="side">
<section class="book" aria-label="Book a time">
${
  start === undefined
    ? html`<p>${left <= 0 ? "You have used all of your hours on this day. Choose another day." : "No free time is left on this day. Choose another day."}</p>`
    : html`<form method="post" action="${base}/book">
<input type="hidden" name="day" value="${day}">
<p class="field"><label for="start">Start</label><select id="start" name="start">${starts.map((s) => option(iso(s), formatLocalTime(s, tz), s === start, reach.get(s)!.at(-1)))}</select></p>
<p class="field"><label for="end">End</label><select id="end" name="end">${allEnds.map((e) => option(iso(e), formatLabTime(e, tz, noon(day)), e === end))}</select></p>
${
  view.projects.length === 0
    ? ""
    : html`<p class="field project"><label for="project">Project</label><select id="project" name="project">${option("", "None", !chosen.project)}${view.projects.map((p) => option(String(p.id), p.name.replace(/[\u202a-\u202e\u2066-\u2069]/g, ""), String(p.id) === chosen.project))}</select></p>`
}
<button type="submit">Book</button>
</form>`
}
</section>
<section class="mine" aria-labelledby="mine">
<h2 id="mine">Your bookings</h2>
${
  mine.length === 0
    ? html`<p>You have no bookings coming up.</p>`
    : html`<ul>${mine.map((b) => {
        const [s, e] = [Date.parse(b.start_at), Date.parse(b.end_at)];
        return html`<li><p><b>${formatDay(s, tz)}</b> ${formatLocalTime(s, tz)} to ${formatLabTime(e, tz, s)}${b.state === "active" ? ", running now" : ""}${b.project ? html`<br>${nameText(b.project.name)}` : ""}</p>
${
  // Cancelling it would end the person's turn (section 10.5).
  b.state === "active"
    ? html`<p class="note">To end it, type /release in IRL Agent.</p>`
    : html`<details><summary>Cancel</summary><form method="post" action="${base}/cancel"><input type="hidden" name="id" value="${b.id}"><input type="hidden" name="day" value="${day}"><button type="submit" class="danger">Cancel this booking</button></form></details>`
}</li>`;
      })}</ul>`
}
</section>
</div>
</div>
</main>`,
  );
}
