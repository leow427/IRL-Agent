/** Colors, type and logo. The booking page uses them too, so that both pages read as one product. */
export const THEME_CSS = `/* OpenCode's default theme, dark and light. Where its own value is too faint for text, the next step of its scale. */
:root {
  color-scheme: light;
  --ground: #ffffff; --panel: #f5f5f5; --raised: #e9e9e9; --line: #bebebe; --ink: #1a1a1a; --soft: #4e4e4e; --quiet: #666666;
  --ask: #3b7dd8; --act: #226bcc; --on-act: #ffffff; --figure: #8f5606; --live: #1b7a3b; --bar: #226bcc; --busy: #077786; --rest: #8a8a8a;
}
@media screen and (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --ground: #0a0a0a; --panel: #141414; --raised: #1e1e1e; --line: #484848; --ink: #eeeeee; --soft: #b5b5b5; --quiet: #8f8f8f;
    --ask: #5c9cf5; --act: #fab283; --on-act: #0a0a0a; --figure: #f5a742; --live: #7fd88f; --bar: #fab283; --busy: #56b6c2; --rest: #6a6a6a;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0; background: var(--ground); color: var(--ink); overflow-wrap: anywhere;
  font: 0.9375rem/1.6 ui-monospace, "SF Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace;
}
main { max-width: 56rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
h1, h2, h3, h4, p, ul { margin: 0; padding: 0; }
h1 { line-height: 0; }
h2, h3, h4 { font-size: inherit; font-weight: 600; }
p { max-width: 68ch; }
a { color: var(--act); text-underline-offset: 0.2em; }
strong { font-weight: 600; color: var(--figure); }
.note { color: var(--quiet); }
:focus-visible { outline: 2px solid var(--act); outline-offset: 2px; }
button, .periods a { font: inherit; color: var(--soft); background: none; border: 0; border-radius: 0; padding: 0.5rem 0.75rem; cursor: pointer; text-decoration: none; }
button:hover, .periods a:hover { background: var(--raised); color: var(--ink); }

.logo { height: 2.25rem; width: auto; display: block; }
.logo path { fill: var(--ink); }
.logo .dim { fill: var(--rest); }
`;

/** The centered start screen of a browser that is not signed in, on both pages. */
export const GATE_CSS = `.gate { min-height: 100vh; min-height: 100svh; display: grid; align-content: center; justify-items: center; gap: 2rem; padding-block: 2rem; }
.gate .logo { height: 3.5rem; }
.gate .box { background: var(--panel); border-left: 0.25rem solid var(--ask); padding: 1.25rem; width: 100%; max-width: 34rem; }
.gate form { margin-top: 1.25rem; }
.gate button { background: var(--act); color: var(--on-act); font-weight: 600; padding: 0.625rem 1rem; }
`;

/** The dashboard's style sheet and script, as text. They hold no data, and the pages hold no inline copy of either (PA-235). */
export const STYLE_CSS = `${THEME_CSS}.periods { display: flex; flex-wrap: wrap; margin: 1.5rem -0.75rem 0; }
.periods a[aria-current] { background: var(--act); color: var(--on-act); font-weight: 600; }
#print { margin-left: auto; }

.top { font-size: clamp(1.25rem, 1.05rem + 1vw, 1.625rem); line-height: 1.4; font-weight: 600; letter-spacing: -0.01em; max-width: 44ch; margin: 2rem 0 0.75rem; text-wrap: balance; }

/* Who has the machine: a side panel where there is room for one. */
.status { background: var(--panel); margin-top: 1.5rem; padding: 1rem; display: grid; gap: 1rem 2rem; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); }
.status h2 { color: var(--soft); font-weight: 400; }
.status p { color: var(--soft); }
.status .name { color: var(--ink); font-weight: 600; }
.status .live { position: relative; padding-left: 1.125rem; }
.status p + .live { margin-top: 0.75rem; }
.status .live::before { content: ""; position: absolute; left: 0; top: 0.5rem; width: 0.5rem; height: 0.5rem; background: var(--live); }
.status .viewer { color: var(--quiet); }

/* A question is a person's message in OpenCode, and the answer stands below it on the same edge. */
section { margin-top: 2.5rem; }
section > h2 { background: var(--panel); border-left: 0.25rem solid var(--ask); padding: 0.75rem 1rem; }
/* No grid here: WebKit cuts lines of text in half where a printed page ends inside one. */
section > div { padding: 1rem 0 0 1.25rem; }
section > div > * + * { margin-top: 0.5rem; }
.pair { display: grid; gap: 1.5rem 2.5rem; margin-top: 2rem; }

table { border-collapse: collapse; width: 100%; }
caption { text-align: left; font-weight: 600; padding-bottom: 0.375rem; }
th, td { text-align: left; font-weight: 400; padding: 0.1875rem 0; vertical-align: baseline; }
thead th { color: var(--quiet); }
.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; padding-left: 1rem; }
.weeks tbody th { white-space: nowrap; }
.m { width: 40%; padding-left: 1rem; }
.pair .m { width: 20%; }
.meter { display: block; width: 100%; height: 0.875rem; background: var(--panel); }
.meter rect { fill: var(--bar); }
.busy .meter rect { fill: var(--busy); }
.none { color: var(--quiet); }

.week { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 1.5rem; }
.week a + a { margin-left: 1rem; }
.day { display: grid; gap: 0 1.5rem; margin-top: 0.75rem; }
.day h4 { font-weight: 400; color: var(--soft); }
.turns { list-style: none; }
.turns li { padding: 0.1875rem 0; }
.turns .time { display: block; color: var(--quiet); font-variant-numeric: tabular-nums; }
.turns .open { color: var(--live); }
.turns .for:not(.none) { color: var(--soft); }

.chart { margin: 1.25rem 0 0; max-width: 40rem; }
.chart p { color: var(--soft); margin-bottom: 0.5rem; }
.chart svg + p { margin-top: 1.25rem; }
.chart svg { display: block; width: 100%; height: 7rem; }
.chart svg.low { height: 3.5rem; }
/* Half of the line falls outside the drawing. */
.chart .axis { stroke: var(--line); stroke-width: 2px; vector-effect: non-scaling-stroke; }
.chart .bar { fill: var(--bar); }
.chart .rest { fill: var(--rest); }
.chart .tip { fill: transparent; }
.chart .tip:hover { fill: var(--ink); fill-opacity: 0.12; }
.scale { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); color: var(--quiet); font-size: 0.8125rem; margin-top: 0.25rem; white-space: nowrap; }
summary { cursor: pointer; color: var(--act); padding: 0.375rem 0; }

dl { margin: 0; }
dl > div + div { margin-top: 1.25rem; }
dd { margin: 0; }
dd.sum { font-size: 1.25rem; line-height: 1.4; }

${GATE_CSS}
@media screen and (max-width: 47.99rem) {
  .turns .who:has(+ :not(:empty))::after { content: ","; }
  .m { width: 28%; }
  .low ~ .scale span:nth-child(even) { visibility: hidden; }
}
@media screen and (max-width: 22rem) {
  .m { display: none; }
  .weeks tbody th { white-space: normal; overflow-wrap: normal; }
}
@media (forced-colors: active) {
  .meter rect, .busy .meter rect, .chart .rest, .logo path, .logo .dim { fill: CanvasText; }
  .chart .bar:not(.rest) { fill: Highlight; }
  .chart .axis { stroke: CanvasText; }
  .meter { background: Canvas; }
  .status .live::before { background: CanvasText; }
  .periods a[aria-current], .gate button { background: Highlight; color: HighlightText; forced-color-adjust: none; }
}
@media screen and (min-width: 48rem), print {
  main { padding-inline: 2rem; }
  .turns li { display: grid; grid-template-columns: 13.5em minmax(0, 1fr) minmax(0, 1.3fr); gap: 0 1rem; }
  .day { grid-template-columns: 7em minmax(0, 1fr); }
  .day h4 { padding-top: 0.1875rem; }
}
@media screen and (min-width: 60rem) { .pair { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media screen and (min-width: 72rem) {
  body:has(.status) { padding-right: 18rem; }
  .status { position: fixed; inset: 0 0 0 auto; width: 18rem; margin: 0; padding: 1.75rem 1.5rem; display: flex; flex-direction: column; gap: 1.75rem; overflow-y: auto; }
  .status .viewer { margin-top: auto; }
}
@media print {
  @page { margin: 1.5cm; }
  :root { font-size: 10pt; --ground: #fff; --panel: #f0f0f0; --ink: #000; --soft: #000; --quiet: #333; --line: #999; --ask: #000; --figure: #000; --live: #000; --bar: #333; --busy: #777; --rest: #999; }
  body { font-size: 1rem; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  main { max-width: none; padding: 0; }
  .periods, nav, .status .viewer, details:not([open]) { display: none; }
  section { margin-top: 1.25rem; }
  h2, h3, thead, caption { break-after: avoid; }
  /* The last three are short and move whole, because WebKit ignores the rule above. The first two can hold long tables. */
  section:nth-of-type(n + 3) { break-inside: avoid; }
  /* Each table of totals too, or WebKit leaves a caption at the end of a page. One longer than a page breaks between its rows,
     but only outside a grid: in one, WebKit cuts rows in half. */
  .pair { display: block; }
  .pair > div { break-inside: avoid; }
  .pair > div + div { margin-top: 1.25rem; }
  li, .day, tr, p, figure, dl > div { break-inside: avoid; }
  /* WebKit would also leave the second heading above a first day that does not fit. So that day may break, without a grid,
     and the heading's own box keeps room for the first turn: 10rem of padding that its background leaves out. */
  .week + .day { display: block; break-inside: auto; }
  .week + .day h4 { float: left; width: 7em; }
  .week + .day ul { margin-left: calc(7em + 1.5rem); }
  section:nth-of-type(2) > h2 {
    break-inside: avoid; border: 0; padding: 0.75rem 1.25rem 10.75rem; margin-bottom: -10rem;
    background: linear-gradient(var(--ask) 0 0) 0 0 / 0.25rem calc(100% - 10rem) no-repeat, linear-gradient(var(--panel) 0 0) 0 0 / 100% calc(100% - 10rem) no-repeat;
  }
}
`;

/**
 * A second press of the sign-in button would find the link used up. The browser's Stop tells the page nothing, so the
 * button works again after 10 seconds, when the first press has long been answered. Print needs the script, so the
 * page hides it until then.
 */
export const PAGE_JS = `document.querySelector("form")?.addEventListener("submit", (e) => {
  const button = e.currentTarget.querySelector("button");
  button.disabled = true;
  setTimeout(() => { button.disabled = false; }, 10000);
});
const printButton = document.querySelector("#print");
if (printButton) {
  printButton.hidden = false;
  printButton.addEventListener("click", () => window.print());
}
`;
