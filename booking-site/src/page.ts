import type { SiteView } from "@irl/shared";
import { html } from "hono/html";
import { bookingChoices, CALENDAR_SPAN_DAYS, hoursText, upcoming } from "../../plugin/src/view/booking";
import { addDays, formatDay, formatDuration, formatLabTime, formatLocalTime, formatMonthDay, labDay, labInstant, labMinuteOfDay } from "../../plugin/src/view/time";
import { LOGO, nameText } from "../../service/src/dashboard/layout";

type Html = ReturnType<typeof html>;
const MIN = 60_000;
const HOUR = 60 * MIN;
/** A row of the day's rule. Zone offsets are whole quarter hours, so on every day each hour begins on a row. */
const ROW = 15 * MIN;
/** Of a person's own bookings, the ones that show at once. More of them would push the day off a phone's screen. */
const SHOWN = 2;
/** The side-by-side lanes that the style sheet has, as many as the seats that the service allows. */
const MAX_LANES = 4;

/** Why a booking was cancelled that the person did not cancel, by its `end_reason`. */
const CANCELLED: Record<string, string> = { admin: "Cancelled by an admin.", maintenance: "Cancelled for maintenance.", outage: "Cancelled. The machine was not available." };

/** What the person chose: from the address, or from a form that was refused. Any text can be in it. */
export type Chosen = Partial<Record<"day" | "start" | "end" | "project" | "done", string>>;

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

/** The start screen of the dashboard. */
const gate = (body: Html) => html`<main class="gate">
<h1>${LOGO}</h1>
<div class="box">${body}</div>
</main>`;

/** `withCode` opens the second form, for a person who has just used it. */
export const signInPage = (base: string, problem?: string, withCode = false) =>
  page(
    base,
    "Sign in to book the lab's machine",
    gate(html`${problemText(problem)}
<h2>Book the lab's machine</h2>
<form method="post" action="${base}/sign-in">
<label for="student-id">Student ID</label>
<input id="student-id" name="student_id" required maxlength="40" inputmode="numeric" pattern="\\s*[0-9]{5,12}\\s*" title="5 to 12 digits" autocomplete="off">
<button type="submit">Sign in</button>
</form>
<details${withCode ? html` open` : ""}>
<summary>Use a code instead</summary>
<p>In IRL Agent on your laptop, type <kbd>/browser</kbd>. It shows a code that signs in this browser.</p>
<form method="post" action="${base}/sign-in">
<label for="code">Code</label>
<input id="code" name="code" required maxlength="40" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false">
<button type="submit">Sign in</button>
</form>
</details>`),
  );

/** "Try again" opens the day and the choices that the person had. Nothing but plain values goes into its address. */
export const messagePage = (base: string, text: string, chosen: Chosen = {}) => {
  const kept = (["day", "start", "end", "project", "done"] as const).flatMap((k) => (/^[\w:.-]{1,40}$/.test(chosen[k] ?? "") ? [[k, chosen[k]!]] : []));
  return page(
    base,
    "Book the lab's machine",
    gate(html`<h2>Book the lab's machine</h2>
<p role="alert">${text}</p>
<p><a class="again" href="${base || "/"}${kept.length > 0 ? `?${new URLSearchParams(kept)}` : ""}">Try again</a></p>`),
  );
};

const option = (value: string, text: string, selected: boolean, until?: number) =>
  html`<option value="${value}"${selected ? html` selected` : ""}${until === undefined ? "" : html` data-until="${until}"`}>${text}</option>`;

/**
 * The page of one day: the asked one when it can be booked, or else the first with a free time. Right after a booking
 * (`booked`) it names that booking in place of the form, so that a second tap cannot book another time.
 */
export function bookingPage(base: string, view: SiteView, over: { problem?: string; done?: string; booked?: boolean; chosen: Chosen }) {
  const { calendar, own } = view;
  const { chosen } = over;
  const { time_zone: tz, rules } = calendar;
  const now = Date.parse(view.now);
  const iso = (ms: number) => new Date(ms).toISOString();
  const choices = bookingChoices(now, tz, rules, own, calendar);
  // The days with a free time, whatever the person has left.
  const freeDays = bookingChoices(now, tz, { ...rules, daily_cap_minutes: 25 * 60 }, { ...own, cap: [] }, calendar).days;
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

  // The address only says which of the person's own bookings to name.
  const booked = over.booked ? own.bookings.find((b) => (b.state === "scheduled" || b.state === "active") && b.start_at === chosen.start) : undefined;
  // The day after is named by its weekday alone: the whole text must fit into the field on a small phone.
  const endText = (e: number) => (labDay(e, tz) === day ? "" : `${formatDay(e, tz).split(" ")[0]} `) + formatLocalTime(e, tz);
  const chosenText = (s: number, e: number) => `${formatLocalTime(s, tz)} to ${endText(e)}`;
  const starts = choices.starts(day);
  const reach = new Map(starts.map((s) => [s, choices.ends(s)]));
  // On another day, few people want the first free time after midnight.
  const start = booked ? undefined : starts.find((s) => iso(s) === chosen.start) ?? starts.find((s) => day === today || labMinuteOfDay(s, tz) >= 9 * 60) ?? starts[0];
  const ends = start === undefined ? [] : reach.get(start)!;
  const end = ends.find((e) => iso(e) === chosen.end) ?? ends.findLast((e) => e <= start! + HOUR) ?? ends[0];
  // Every end that some start has: the script narrows them to the chosen start's, and without it the workstation refuses the rest.
  const allEnds = [...new Set([...reach.values()].flat())].sort((a, b) => a - b);

  const ticks = Array.from({ length: rows }, (_, i) => from + i * ROW).map((t, i) => {
    const m = labMinuteOfDay(t, tz);
    // In the low rows of the night there is room for every fourth hour.
    const low = m < 7 * 60 && m % 240 !== 0 ? " low" : "";
    if (m % 60 === 0) return html`<li class="tick hour${low} s${i}"><span>${formatLocalTime(t, tz).replace(":00", "")}</span></li>`;
    return m % rules.step_minutes === 0 ? html`<li class="tick ${m % 30 === 0 ? "half" : "step"}${low} s${i}"></li>` : "";
  });
  const step = rules.step_minutes * MIN;
  // The time that is still free but cannot be booked any more: from the rule's first row to the first step after the lead time.
  let soonest = Math.max(from, Math.ceil((now + rules.lead_minutes * MIN) / MIN) * MIN);
  while (soonest > from && soonest < to && labMinuteOfDay(soonest, tz) % rules.step_minutes !== 0) soonest += MIN;
  // Only its whole rows: a step need not begin on one, and the first time that can be booked must not look taken.
  const gone = Math.floor((Math.min(soonest, to) - from) / ROW);
  const slots = starts.map(
    (s) => html`<a class="slot ${place(s, s + step)}" tabindex="-1" data-start="${iso(s)}" href="${base || "/"}?${new URLSearchParams({ day, start: iso(s) }).toString()}"></a>`,
  );
  // With several seats, each has a lane, so a time with a free seat keeps a free lane to tap.
  const seats = Math.min(rules.capacity ?? 1, MAX_LANES);
  const laneEnds = new Array<number>(seats).fill(-Infinity);
  const lane = (s: number, e: number) => {
    const free = laneEnds.findIndex((end) => end <= s);
    const i = free === -1 ? seats - 1 : free;
    laneEnds[i] = Math.max(laneEnds[i]!, e);
    return ` l${i + 1}`;
  };
  const taken = [
    ...calendar.bookings.map((b) => ({ s: Date.parse(b.start_at), e: Date.parse(b.end_at), kind: b.yours ? " yours" : "", name: b.yours ? html`You` : nameText(b.owner.display_name) })),
    ...calendar.blocks.map((b) => ({ s: Date.parse(b.start_at), e: Date.parse(b.end_at), kind: " block", name: html`Maintenance` })),
  ]
    .filter((x) => x.s < to && x.e > from)
    .sort((a, b) => a.s - b.s)
    .map((x) => (seats > 1 && x.kind !== " block" ? { ...x, kind: x.kind + lane(x.s, x.e) } : x));

  // The rows before 7 AM on the lab's clock are low, unless something is in them.
  const seven = labInstant(day, 7 * 60, tz);
  const night = seven > from && !taken.some((x) => x.s < seven) && !(start !== undefined && start < seven) ? Math.round((seven - from) / ROW) : 0;

  const item = (b: ReturnType<typeof upcoming>[number]) => {
    const [s, e] = [Date.parse(b.start_at), Date.parse(b.end_at)];
    const text = html`<b>${formatDay(s, tz)}</b> ${formatLocalTime(s, tz)} to ${formatLabTime(e, tz, s)}`;
    if (b.state === "no_show") return html`<li><p>${text}<br><span class="late">Missed. It was not started in time.</span></p></li>`;
    if (b.state === "cancelled") return html`<li><p>${text}<br><span class="late">${CANCELLED[b.end_reason ?? ""] ?? "Cancelled."}</span></p></li>`;
    return html`<li><p>${text}${b.state === "active" ? ", running now" : ""}${b.project ? html`<br><span class="for">${nameText(b.project.name)}</span>` : ""}${
      b.state === "scheduled" && s <= now
        ? html`<br><span class="late">Started. Open IRL Agent and press I'm here ${
            // No time while an outage holds the timer.
            view.start_by ? `by ${formatLocalTime(Date.parse(view.start_by), tz)}, or you lose it.` : "to begin."
          }</span>`
        : ""
    }</p>
${
  // Cancelling it would end the person's turn (section 10.5).
  b.state === "active"
    ? html`<p class="note">To keep it longer, type /extend in IRL Agent. To end it, type /release.</p>`
    : html`<details><summary><span class="shut">Cancel</span><span class="keep">Keep it</span></summary><form method="post" action="${base}/cancel"><input type="hidden" name="id" value="${b.id}"><input type="hidden" name="day" value="${day}"><button type="submit" class="danger">Cancel this booking</button></form></details>`
}</li>`;
  };
  // One whose time has come is the first. The latest one that was missed or cancelled stands last, beside the fold and not in place of one that is coming.
  const coming = upcoming(own, now);
  const missed = own.bookings.filter((b) => b.state === "no_show" || b.state === "cancelled").toSorted((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at));
  const shown = [...coming.slice(0, SHOWN), ...missed.slice(0, 1)];
  const folded = [...coming.slice(SHOWN), ...missed.slice(1)];
  const left = choices.left(day);
  const startRule = rules.no_show_minutes === undefined ? "" : html`<p class="note">When it starts, open IRL Agent and press I'm here within ${formatDuration(rules.no_show_minutes * MIN)}, or you lose it.</p>`;
  const longDay = `${formatDay(noon(day), tz).split(" ")[0]}, ${formatMonthDay(noon(day), tz)}`;

  return page(
    base,
    "Book the lab's machine",
    html`<header>
<h1>${LOGO}<span>Book the lab's machine</span></h1>
<form method="post" action="${base}/sign-out"><span>${nameText(view.display_name)}</span> <button type="submit">Sign out</button></form>
</header>
<nav aria-label="Days"><ol class="days">${days.map((d) => {
      const [weekday, date] = formatDay(noon(d), tz).split(" ");
      const none = choices.days.includes(d) ? "" : freeDays.includes(d) ? "0 h left" : "full";
      return html`<li><a href="${base || "/"}?day=${d}"${d === day ? html` aria-current="date"` : ""}${none === "" ? "" : html` class="${none === "full" ? "full" : "spent"}"`}><span>${d === today ? "Today" : weekday}</span> <b>${date}</b>${none === "" ? "" : html`<small>${none}</small>`}</a></li>`;
    })}</ol></nav>
<main>
${problemText(over.problem)}
${over.done && !over.booked ? html`<p class="done" role="status">${over.done}</p>` : ""}
${
  shown.length === 0
    ? html`<section class="mine"><p>You have no bookings coming up.</p></section>`
    : html`<section class="mine" aria-labelledby="mine">
<h2 id="mine">Your bookings</h2>
<ul>${shown.map(item)}</ul>
${folded.length > 0 ? html`<details class="more"${over.done && !over.booked ? html` open` : ""}><summary>${folded.length} more</summary><ul>${folded.map(item)}</ul></details>` : ""}
</section>`
}
<div class="columns">
<section class="day" aria-labelledby="day">
<h2 id="day">${longDay}</h2>
<p class="note">${left > 0 ? `You have ${hoursText(left)} left to book on this day.` : ""} ${taken.length === 0 ? "Nothing is booked yet." : ""} ${soonest > from && rules.lead_minutes > 0 ? `Bookings start at least ${formatDuration(rules.lead_minutes * MIN)} from now.` : ""} ${seats > 1 ? `Up to ${seats} people can use the machine at the same time. A time is full only when all ${seats} seats are booked. ` : ""}Times are in the lab's time zone, ${tz.replaceAll("_", " ")}.</p>
${start === undefined ? "" : html`<p class="hint" aria-hidden="true" hidden>Choose a start on the ruler, then an end.</p>`}
<div class="rule${seats > 1 ? ` lanes n${seats}` : ""}"${night > 0 ? html` data-night="${night}"` : ""} data-from="${from}" data-rows="${rows}" data-step="${step}">
<ol class="ticks ${whole}" aria-hidden="true">${ticks}</ol>
<div class="slots ${whole}" aria-hidden="true">${gone > 0 ? html`<div class="gone s0 e${gone}"><span>Too late to book</span></div>` : ""}${slots}${start === undefined ? "" : html`<div class="pick ${place(start, end!)}"><b>${chosenText(start, end!)}</b> <span>not booked yet</span></div>`}</div>
<ol class="taken ${whole}" aria-label="Already booked">${taken.map((x) => html`<li class="${place(x.s, x.e)}${x.kind}"><b>${x.name}</b> <span>${span(x.s, x.e)}</span></li>`)}</ol>
</div>
</section>
<section class="book" aria-label="Book a time">
${
  booked
    ? html`<p role="status"><b>Booked:</b> ${formatDay(Date.parse(booked.start_at), tz)}, ${formatLocalTime(Date.parse(booked.start_at), tz)} to ${formatLabTime(Date.parse(booked.end_at), tz, Date.parse(booked.start_at))}</p>
${startRule}
<p><a class="again" href="${base || "/"}?day=${day}">Book another time</a></p>`
    : start === undefined
    ? html`<p>${!freeDays.includes(day) ? "No free time is left on this day." : left > 0 ? "Too little of your time is left on this day." : "You have used all of your hours on this day."} Choose another day.</p>`
    : html`<form method="post" action="${base}/book" autocomplete="off">
<input type="hidden" name="day" value="${day}">
<p class="field"><label for="start">Start</label><select id="start" name="start">${starts.map((s) => option(iso(s), formatLocalTime(s, tz), s === start, reach.get(s)!.at(-1)))}</select></p>
<p class="field"><label for="end">End</label><select id="end" name="end">${allEnds.map((e) => option(iso(e), endText(e), e === end))}</select></p>
${
  view.projects.length === 0
    ? ""
    : html`<p class="field project"><label for="project">Project</label><select id="project" name="project">${option("", "None", !chosen.project)}${view.projects.map((p) => option(String(p.id), p.name.replace(/[\u202a-\u202e\u2066-\u2069]/g, ""), String(p.id) === chosen.project))}</select></p>`
}
<button type="submit" class="act">Book</button>
</form>
${startRule}`
}
</section>
</div>
</main>`,
  );
}
