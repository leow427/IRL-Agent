/** 25 hours of quarter rows, for the day on which the clocks go back. The page's policy allows no style in the page itself. */
const PLACES = Array.from({ length: 101 }, (_, i) => `.s${i}{grid-row-start:${i + 1}}.e${i}{grid-row-end:${i + 1}}`).join("");

export const STYLE_CSS = `
:root {
  --plate: #fbfcfc; --steel: #e4e8ea; --edge: #c3cbd1; --ink: #1a2333; --quiet: #56616d; --mark: #2c3e9e; --on-mark: #ffffff; --wash: #dfe3f5; --alert: #a3271f; --alert-wash: #f8e6e4;
  --figures: "DIN Alternate", "Bahnschrift", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root { --plate: #12171e; --steel: #232b35; --edge: #465362; --ink: #e6ebef; --quiet: #a3afba; --mark: #a9b8ff; --on-mark: #12171e; --wash: #2a3358; --alert: #ff9d8f; --alert-wash: #3a2220; }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0 auto; max-width: 62rem; padding: 0 max(1rem, env(safe-area-inset-right)) 2rem max(1rem, env(safe-area-inset-left)); background: var(--plate); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; }
h1, h2 { margin: 0; font-family: var(--figures); font-weight: 700; line-height: 1.2; text-wrap: balance; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.25rem; }
p { margin: 0; }
ol, ul { margin: 0; padding: 0; list-style: none; }
a { color: var(--mark); }
.note { color: var(--quiet); font-size: 0.875rem; }
:focus-visible { outline: 3px solid var(--mark); outline-offset: 2px; }

button, select, input { min-height: 2.75rem; border-radius: 4px; font: inherit; color: inherit; touch-action: manipulation; }
select, input { width: 100%; border: 1px solid var(--quiet); background: var(--plate); padding: 0 0.625rem; }
button { border: 0; padding: 0 1.25rem; background: var(--mark); color: var(--on-mark); font-weight: 600; cursor: pointer; }
form[data-sent] button { opacity: 0.6; }
button:active { filter: brightness(0.9); }
button.quiet { background: none; color: var(--mark); padding: 0 0.25rem; font-weight: 400; text-decoration: underline; }
button.danger { background: var(--alert); color: var(--plate); }
label { font-size: 0.875rem; color: var(--quiet); }

header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 1.5rem; padding: 0.75rem 0; }
header form { display: flex; align-items: center; gap: 0.5rem; }

.days { display: flex; overflow-x: auto; border-block: 1px solid var(--edge); scrollbar-width: thin; }
.days li { flex: 1 0 3.75rem; }
.days a { display: flex; flex-direction: column; align-items: center; min-height: 4.25rem; padding: 0.5rem 0.25rem 0.25rem; color: inherit; text-decoration: none; font-size: 0.8125rem; line-height: 1.2; }
.days a:focus-visible { outline-offset: -3px; }
.days b { font: 700 1.375rem/1.2 var(--figures); }
.days small { color: var(--quiet); }
.days .full span, .days .full b { color: var(--quiet); font-weight: 400; }
.days a[aria-current] { box-shadow: inset 0 -4px var(--mark); background: var(--wash); }

main { padding-top: 1.25rem; }
.columns { display: grid; gap: 1.25rem; }
.problem, .done { margin-bottom: 1.25rem; padding: 0.75rem 1rem; border-radius: 4px; }
.problem { background: var(--alert-wash); color: var(--alert); }
.done { background: var(--wash); }
/* On a phone the form stays at the bottom of the screen while a person looks for a time. */
.side { display: contents; }
.book { position: sticky; bottom: 0; margin: 0 -1rem; padding: 0.5rem 1rem max(0.75rem, env(safe-area-inset-bottom)); background: var(--plate); border-top: 1px solid var(--edge); }
.book form { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
.book button { align-self: end; padding: 0 0.5rem; line-height: 1.15; }
.book form:not(:has(.project)) button { grid-column: 1 / -1; }
.day .note { margin: 0.125rem 0 0.75rem; }

.rule { display: grid; grid-template-columns: 4.75rem 1fr; grid-auto-rows: minmax(0.75rem, auto); }
.rule > * { display: grid; grid-template-rows: subgrid; }
.ticks { grid-column: 1; background: var(--steel); border-right: 2px solid var(--quiet); }
.tick { grid-column: 1; justify-self: end; width: 0.625rem; height: 0; border-top: 1px solid var(--quiet); }
.tick.half { width: 1.125rem; }
.tick.hour { width: 100%; border-color: var(--edge); }
.tick.hour span { display: block; padding: 0.125rem 0 0 0.5rem; font: 700 0.9375rem/1.2 var(--figures); font-variant-numeric: tabular-nums; }
.slots, .taken { grid-column: 2; grid-template-columns: 1fr; }
.taken { pointer-events: none; }
.slots > *, .taken > * { grid-column: 1; }
.slot { border-top: 1px solid transparent; touch-action: manipulation; }
.pick { scroll-margin-block: 1rem 12rem; pointer-events: none; margin-left: 2px; border: 2px solid var(--mark); border-left-width: 8px; background: color-mix(in srgb, var(--wash) 70%, transparent); }
.taken li { display: flex; flex-wrap: wrap; align-content: start; gap: 0 0.625rem; margin: 0 0 1px 2px; padding: 0 0.625rem; background: var(--steel); border-left: 8px solid var(--edge); font-size: 0.875rem; line-height: 1.4; overflow-wrap: anywhere; }
.taken .yours { border-color: var(--mark); background: var(--wash); }
@media (hover: hover) { .slot:hover { background: var(--wash); } button.quiet:hover { text-decoration-thickness: 2px; } }

.mine li { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 0 1rem; padding: 0.625rem 0; border-bottom: 1px solid var(--edge); }
.mine summary { color: var(--mark); cursor: pointer; text-decoration: underline; min-height: 1.75rem; }

.plain { display: grid; gap: 1rem; max-width: 26rem; padding-top: 12vh; }
.plain .problem { margin: 0; }
.plain form { display: grid; gap: 0.5rem; }
.plain #code { min-height: 3.5rem; font: 700 1.75rem/1 var(--figures); letter-spacing: 0.08em; text-transform: uppercase; }
kbd { font: inherit; font-weight: 600; }

@media (min-width: 48rem) {
  .columns { grid-template-columns: 1fr 20rem; gap: 3rem; align-items: start; }
  .side { display: grid; gap: 2rem; position: sticky; top: 1rem; }
  .book { position: static; margin: 0; padding: 0; border: 0; }
  .book form { gap: 0.625rem; }
  .book .project, .book button { grid-column: 1 / -1; }
}
${PLACES}
`;

/** The page works without this. It narrows the ends to the chosen start, and lets a person choose on the rule itself. */
export const PAGE_JS = `
/* A second tap must not send a form again: the second booking would be refused as overlapping the first. */
addEventListener("submit", (e) => {
  if ("sent" in e.target.dataset) return e.preventDefault();
  e.target.dataset.sent = "";
});
addEventListener("pageshow", () => {
  for (const form of document.forms) delete form.dataset.sent;
});
const today = document.querySelector(".days [aria-current]");
if (today) today.parentElement.parentElement.scrollLeft = today.offsetLeft - 60;
const start = document.getElementById("start");
if (start) {
  const end = document.getElementById("end");
  const button = end.form.querySelector("button");
  const rule = document.querySelector(".rule");
  const pick = rule.querySelector(".pick");
  const from = Number(rule.dataset.from);
  const step = Number(rule.dataset.step);
  const rows = Number(rule.dataset.rows);
  const ends = [...end.options];
  const at = (o) => Date.parse(o.value);
  const row = (t) => Math.min(rows, Math.max(0, Math.round((t - from) / 900000))) + 1;
  let length = at(end) - at(start);
  const draw = () => {
    length = at(end) - at(start);
    pick.style.gridRow = row(at(start)) + " / " + row(at(end));
    button.textContent = "Book " + start.selectedOptions[0].text + " to " + end.selectedOptions[0].text;
  };
  /* The ends of the chosen start, at the length chosen before or the longest that fits. */
  const narrow = () => {
    const until = Number(start.selectedOptions[0].dataset.until);
    const fit = ends.filter((o) => at(o) > at(start) && at(o) <= until);
    end.replaceChildren(...fit);
    (fit.findLast((o) => at(o) <= at(start) + length) || fit[0]).selected = true;
    draw();
  };
  start.addEventListener("change", () => {
    narrow();
    pick.scrollIntoView({ block: "nearest" });
  });
  end.addEventListener("change", draw);
  /* The first tap picks the start, and the next one below it the end. */
  let begun = false;
  rule.addEventListener("click", (e) => {
    const slot = e.target.closest(".slot");
    if (!slot) return;
    e.preventDefault();
    const last = Date.parse(slot.dataset.start) + step;
    const to = [...end.options].find((o) => at(o) === last);
    if (begun && to) {
      to.selected = true;
      begun = false;
      return draw();
    }
    start.value = slot.dataset.start;
    begun = true;
    narrow();
  });
  narrow();
}
`;
