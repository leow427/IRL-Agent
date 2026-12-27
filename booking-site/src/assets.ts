import { GATE_CSS, THEME_CSS } from "../../service/src/dashboard/assets";
import { ANSWER_WAIT_MS } from "./relay";

/** 25 hours of quarter rows, for the day on which the clocks go back. The page's policy allows no style in the page itself. */
const PLACES = Array.from({ length: 101 }, (_, i) => `.s${i}{grid-row-start:${i + 1}}.e${i}{grid-row-end:${i + 1}}`).join("");
/** The rows before 7 AM, low. Their number depends on the day's clock change and, today, on the hour. */
const NIGHTS = Array.from({ length: 40 }, (_, i) => `[data-night="${i + 1}"]{grid-template-rows:repeat(${i + 1},0.125rem)}`).join("");

export const STYLE_CSS = `${THEME_CSS}
/* What the dashboard has no use for: the theme's red, and a gray between two of its own. */
:root { --bad: #b3262b; --on-bad: #ffffff; --taken: color-mix(in srgb, var(--raised), var(--line) 25%); }
@media (prefers-color-scheme: dark) { :root { --bad: #e88088; --on-bad: #0a0a0a; } }
body > header, body > nav, main { max-width: 64rem; margin: 0 auto; padding: 0 max(1rem, env(safe-area-inset-right)) 0 max(1rem, env(safe-area-inset-left)); }
ol { margin: 0; padding: 0; }
ol, ul { list-style: none; }
summary { cursor: pointer; }
.note, .hint { color: var(--soft); font-size: 0.8125rem; }
.act, .danger { min-height: 2.75rem; font-weight: 600; touch-action: manipulation; }
.act, .act:hover { background: var(--act); color: var(--on-act); }
.danger, .danger:hover { background: var(--bad); color: var(--on-bad); }
form[data-sent] button { opacity: 0.6; }
button:active { filter: brightness(0.9); }

body > header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding-block: 1rem; }
header h1 { display: flex; align-items: center; gap: 1rem; }
header h1 span { display: none; color: var(--soft); font-weight: 400; font-size: 0.9375rem; line-height: 1.4; }
header .logo { flex: none; height: 1.75rem; }
header form { display: flex; align-items: center; min-width: 0; font-size: 0.8125rem; line-height: 1.4; text-align: right; }
header form span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
header button { flex: none; min-height: 2.75rem; margin-right: -0.75rem; text-decoration: underline; text-underline-offset: 0.2em; }

.days { display: flex; overflow-x: auto; background: var(--panel); scrollbar-width: thin; }
.days li { flex: 1 0 4rem; }
.days a { display: flex; flex-direction: column; align-items: center; min-height: 4rem; padding: 0.5rem 0.25rem 0.25rem; color: var(--soft); text-decoration: none; font-size: 0.8125rem; line-height: 1.3; }
.days a:focus-visible { outline-offset: -4px; }
.days a:hover { background: var(--raised); }
.days b { color: var(--ink); font-size: 1.125rem; font-weight: 600; }
.days small { font-size: 0.6875rem; line-height: 1.2; white-space: nowrap; }
.days .full b, .days .spent b { color: var(--quiet); font-weight: 400; }
.days .full b { text-decoration: line-through; }
.days a[aria-current], .days a[aria-current] b { background: var(--act); color: var(--on-act); }
.days a[aria-current]:focus-visible { outline-color: var(--on-act); }

main { padding-block: 1.25rem 2rem; }
.problem, .done { max-width: none; margin-bottom: 1.25rem; padding: 0.75rem 1rem; background: var(--panel); border-left: 0.25rem solid var(--live); }
.problem { border-color: var(--bad); color: var(--bad); font-weight: 600; }

.mine { margin-bottom: 1.5rem; }
.mine > p { color: var(--soft); }
.mine h2 { margin-bottom: 0.25rem; }
.mine ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr)); align-items: start; gap: 0 2rem; }
.mine li { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.375rem 0; border-bottom: 1px solid var(--raised); }
.mine li p { min-width: 0; line-height: 1.4; }
/* The note of a running booking stands below its time, at the full width. */
.mine li:has(> .note) { display: block; }
.mine li b { font-weight: 600; }
.mine .for { color: var(--soft); }
.mine .late { color: var(--bad); }
.mine li summary { display: grid; align-items: center; min-height: 2.75rem; padding: 0 0.75rem; border: 1px solid var(--quiet); color: var(--ink); white-space: nowrap; list-style: none; touch-action: manipulation; }
.mine li summary::-webkit-details-marker { display: none; }
.mine li details[open] .shut, .mine li details:not([open]) .keep { display: none; }
/* The second step stands on a line of its own, so a double tap on the first cannot reach it. */
.mine li:has([open]) { padding-bottom: 3.75rem; }
.mine li form { position: absolute; right: 0; bottom: 0.5rem; }
.mine .more > summary { padding: 0.625rem 0; }

.day h2 { font-size: 1.25rem; line-height: 1.4; }
.day .rule { margin-top: 0.75rem; }
.rule { display: grid; grid-template-columns: 4.5rem 1fr; grid-auto-rows: minmax(0.875rem, auto); overflow-anchor: none; }
${NIGHTS}
.rule > * { display: grid; grid-template-rows: subgrid; }
.ticks { grid-column: 1 / -1; grid-template-columns: subgrid; }
.tick { grid-column: 1; justify-self: end; width: 0.25rem; height: 0; border-top: 1px solid var(--line); }
.tick.half { width: 0.5rem; }
.tick.hour { grid-column: 1 / -1; width: 100%; border-color: var(--raised); }
.tick.hour span { display: block; padding-top: 0.125rem; color: var(--soft); font-size: 0.8125rem; line-height: 1; }
[data-night] .low { visibility: hidden; }
.slots, .taken { grid-column: 2; grid-template-columns: 1fr; }
.slots { border-left: 1px solid var(--line); }
.taken { pointer-events: none; }
.slots > *, .taken > * { grid-column: 1; }
.slot { touch-action: manipulation; }
/* Free time that can no longer be booked. In the low rows of the night there is no room for its words. */
.gone { overflow: hidden; padding: 0 0.625rem; background: repeating-linear-gradient(90deg, var(--line) 0 1px, var(--ground) 1px 0.5rem); color: var(--soft); font-size: 0.8125rem; line-height: 0.875rem; }
.gone span { padding-inline: 0.25rem; background: var(--ground); }
[data-night] .gone { font-size: 0; line-height: 0; }
/* An outline in the button's color: a wish, and quieter than a booking. */
.pick { display: flex; flex-wrap: wrap; align-content: center; gap: 0 0.625rem; scroll-margin-block: 1rem; pointer-events: none; padding: 0 0.625rem; outline: 2px dashed var(--act); outline-offset: -2px; background: var(--ground); color: var(--ink); font-size: 0.8125rem; line-height: 0.875rem; }
.pick b { font-weight: 600; }
.taken li { display: flex; flex-wrap: wrap; align-content: start; gap: 0 0.625rem; margin: 0 0 1px 1px; padding: 0 0.625rem 0 0.375rem; background: var(--taken); border-left: 0.25rem solid var(--rest); color: var(--soft); font-size: 0.8125rem; line-height: 1.5; }
.taken b { color: var(--ink); font-weight: 600; }
.taken .yours { background: var(--act); border-color: var(--act); }
.taken .yours, .taken .yours b { color: var(--on-act); }
.taken .block { background: repeating-linear-gradient(135deg, var(--taken) 0 0.375rem, var(--panel) 0.375rem 0.75rem); }
/* Several seats: a lane for each. A band never stretches the ruler, and where its time has no room, the ruler tells it. */
.n2 .taken { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.n3 .taken { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.n4 .taken { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.lanes .l2 { grid-column: 2; }
.lanes .l3 { grid-column: 3; }
.lanes .l4 { grid-column: 4; }
.lanes .block { grid-column: 1 / -1; }
.lanes .taken li:not(.block) { container-type: size; overflow: hidden; padding-right: 0; line-height: 1.2; }
@container (max-width: 6.99rem) or (max-height: 3.89rem) { .lanes .taken li:not(.block) span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } }
/* The chosen time goes across the lanes and above the bands, with its words where the lanes fill last. */
.lanes .pick { z-index: 1; justify-content: flex-end; background: none; }
.lanes .pick > * { background: var(--ground); }
@media (max-width: 63.99rem) {
  .lanes { grid-template-columns: 3rem 1fr; }
  .lanes .taken li:not(.block) { padding-left: 0.1875rem; font-size: 0.6875rem; }
}
@media (hover: hover) { .slot:hover { background: var(--line); } }

/* The prompt of OpenCode. On a phone it stays at the bottom of the screen while a person looks for a time. */
.book { background: var(--panel); border-left: 0.25rem solid var(--ask); }
/* The end can name the next day, so it gets more room than the start. */
.book form { display: grid; grid-template-columns: 7.25rem 1rem 1fr; gap: 0.5rem 0; }
.book .field:nth-of-type(2) { grid-column: 2 / -1; margin-left: 0.5rem; }
.book .project { grid-column: 1 / 3; }
.book .note { margin-top: 0.5rem; font-size: 0.75rem; line-height: 1.3; }
.again { display: inline-block; padding: 0.625rem 0.75rem; border: 1px solid var(--quiet); color: var(--ink); text-decoration: none; }
.again:hover { background: var(--raised); }
.book .again { margin-top: 0.5rem; }
.field { position: relative; }
.field label { position: absolute; top: 0.25rem; left: 0.625rem; color: var(--soft); font-size: 0.75rem; line-height: 1.2; pointer-events: none; }
.field::after { content: ""; position: absolute; top: 1.75rem; right: 0.625rem; border: 0.25rem solid transparent; border-top: 0.375rem solid var(--soft); border-bottom: 0; pointer-events: none; }
/* Below 16 pixels, an iPhone zooms in on a field. */
select, input { width: 100%; border: 1px solid var(--quiet); border-radius: 0; background: var(--ground); color: var(--ink); font: inherit; font-size: max(1rem, 16px); touch-action: manipulation; }
select { appearance: none; height: 3rem; padding: 1.0625rem 1.25rem 0 0.5625rem; text-overflow: ellipsis; }
.book button { margin-left: 0.5rem; padding: 0 0.5rem; line-height: 1.25; }
.book form:not(:has(.project)) button { grid-column: 1 / -1; margin-left: 0; }

${GATE_CSS}
.gate .problem { margin: 0 0 1rem; padding: 0; border: 0; }
.gate h2 { margin-bottom: 0.5rem; }
.gate form { display: grid; gap: 0.5rem; }
.gate label { color: var(--soft); }
.gate input { height: 3.25rem; padding: 0 0.75rem; font-size: 1.5rem; letter-spacing: 0.08em; text-transform: uppercase; }
.gate details { margin-top: 1.25rem; }
.gate summary { padding: 0.625rem 0; color: var(--act); }
.gate form button { justify-self: start; margin-top: 0.5rem; }
kbd { font: inherit; font-weight: 600; color: var(--figure); }

@media (max-width: 47.99rem) and (min-height: 28rem) {
  html { scroll-padding-bottom: calc(10rem + env(safe-area-inset-bottom)); }
  /* The form then sticks within all of <main>, also while the ruler is still below the screen. */
  .columns { display: contents; }
  .book { position: sticky; bottom: 0; margin: 1rem -1rem 0; padding: 0.5rem 1rem max(0.5rem, env(safe-area-inset-bottom)) 0.75rem; }
}
/* A phone needs the room for the ruler. The page after a booking says it there too. */
@media (max-width: 47.99rem) { .book form + .note { display: none; } }
@media (max-width: 47.99rem) and (max-height: 27.99rem) { .book { margin-top: 1rem; padding: 0.75rem; } }
@media (min-width: 48rem) {
  body > header, body > nav, main { padding-inline: max(2rem, env(safe-area-inset-left)) max(2rem, env(safe-area-inset-right)); }
  header h1 span { display: block; }
  .columns { display: grid; grid-template-columns: minmax(0, 1fr) 20rem; gap: 2rem; align-items: start; }
  .book { position: sticky; top: 1rem; padding: 1rem; }
  .book .project, .book button { grid-column: 1 / -1; margin-left: 0; }
}
@media (forced-colors: active) {
  .logo path, .logo .dim { fill: CanvasText; }
  select { appearance: auto; }
  .field::after { display: none; }
  .pick, .gone { forced-color-adjust: auto; }
  .taken .yours, .taken .yours b, .act, .danger, .gate button, .days a[aria-current], .days a[aria-current] b { background: Highlight; color: HighlightText; forced-color-adjust: none; }
}
${PLACES}
`;

/** Twice the site's wait, for the change and for the page that shows it, and some time for the network. */
const SENT_MS = 2 * ANSWER_WAIT_MS + 5_000;

/** The page works without this. It narrows the ends to the chosen start, and lets a person choose on the rule itself. */
export const PAGE_JS = `
/* A second tap must not send a form again: the second booking would be refused as overlapping the first. After the
   browser's Stop, which tells the page nothing, the form opens again once the first request is over. */
addEventListener("submit", (e) => {
  if (e.timeStamp - e.target.dataset.sent < ${SENT_MS}) return e.preventDefault();
  e.target.dataset.sent = e.timeStamp;
});
addEventListener("pageshow", () => {
  for (const form of document.forms) delete form.dataset.sent;
});
const today = document.querySelector(".days [aria-current]");
if (today) {
  const days = today.closest("ol");
  days.scrollLeft = today.offsetLeft - days.offsetLeft - today.offsetWidth;
}
const start = document.getElementById("start");
if (start) {
  const end = document.getElementById("end");
  const button = end.form.querySelector("button");
  const rule = document.querySelector(".rule");
  const pick = rule.querySelector(".pick");
  const from = Number(rule.dataset.from);
  const step = Number(rule.dataset.step);
  const rows = Number(rule.dataset.rows);
  document.querySelector(".hint").hidden = false;
  const ends = [...end.options];
  const at = (o) => Date.parse(o.value);
  const row = (t) => Math.min(rows, Math.max(0, Math.round((t - from) / 900000))) + 1;
  let length = at(end) - at(start);
  const draw = () => {
    length = at(end) - at(start);
    /* The low rows of the night have no room for a chosen time. */
    if (row(at(start)) <= Number(rule.dataset.night)) delete rule.dataset.night;
    pick.style.gridRow = row(at(start)) + " / " + row(at(end));
    const text = start.selectedOptions[0].text + " to " + end.selectedOptions[0].text;
    pick.querySelector("b").textContent = text;
    button.textContent = "Book " + text;
  };
  /* The ends of the chosen start, at the length chosen before or the longest that fits. */
  const narrow = () => {
    const until = Number(start.selectedOptions[0].dataset.until);
    const fit = ends.filter((o) => at(o) > at(start) && at(o) <= until);
    end.replaceChildren(...fit);
    (fit.findLast((o) => at(o) <= at(start) + length) || fit[0]).selected = true;
    draw();
  };
  /* The browser must not restore the lists itself: it knows nothing of the narrowed ends, nor of a time that is taken by now. */
  const project = end.form.elements.project;
  const has = (list, value) => [...list.options].some((o) => o.value === value);
  const keep = () => history.replaceState([start.value, end.value, project?.value], "");
  /* The first tap picks the start, and the next one below it the end. A choice from a list begins again. */
  let begun = false;
  start.addEventListener("change", () => {
    begun = false;
    narrow();
    keep();
    pick.scrollIntoView({ block: "nearest" });
  });
  end.addEventListener("change", () => {
    begun = false;
    draw();
    keep();
  });
  project?.addEventListener("change", keep);
  rule.addEventListener("click", (e) => {
    const slot = e.target.closest(".slot");
    if (!slot) return;
    e.preventDefault();
    const last = Date.parse(slot.dataset.start) + step;
    const to = [...end.options].find((o) => at(o) === last);
    if (begun && to) {
      to.selected = true;
      begun = false;
      draw();
      return keep();
    }
    start.value = slot.dataset.start;
    begun = true;
    const top = slot.getBoundingClientRect().top;
    narrow();
    keep();
    /* The night may have opened: what the person pressed stays under the finger. */
    scrollBy(0, slot.getBoundingClientRect().top - top);
  });
  /* After Back or a reload: what the person had chosen, as far as it can still be booked, and else what the page suggests. */
  const [oldStart, oldEnd, oldProject] = history.state ?? [];
  if (has(start, oldStart)) {
    start.value = oldStart;
    length = Date.parse(oldEnd) - at(start);
  }
  if (project && has(project, oldProject)) project.value = oldProject;
  narrow();
}
`;
