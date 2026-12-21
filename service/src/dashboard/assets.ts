/** The dashboard's style sheet and script, as text. They hold no data, and the pages hold no inline copy of either (PA-235). */
export const STYLE_CSS = `:root {
  color-scheme: light;
  --paper: #ffffff; --ink: #1b2430; --quiet: #566272; --line: #d5dbe2; --mark: #1f5fbf; --link: #1a55ad; --on-link: #ffffff;
}
@media screen and (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --paper: #141a21; --ink: #e8edf2; --quiet: #a7b2be; --line: #36414d; --mark: #5b93e0; --link: #8db7f2; --on-link: #141a21;
  }
}
* { box-sizing: border-box; }
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 62rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; background: var(--paper); color: var(--ink); overflow-wrap: anywhere; }
h1 { font-size: 1.125rem; margin: 0 0 1rem; }
h2 { font-size: 1.25rem; line-height: 1.3; margin: 0; }
h3 { font-size: 1rem; margin: 1.75rem 0 0.25rem; }
h4 { font-size: 1rem; font-weight: 400; color: var(--quiet); margin: 1rem 0 0; }
p { margin: 0 0 0.5rem; max-width: 42rem; }
a { color: var(--link); }
button { font: inherit; padding: 0.75rem 1.25rem; cursor: pointer; }
:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }

nav { display: flex; flex-wrap: wrap; gap: 0 1.25rem; }
nav a { padding: 0.5rem 0; }
.periods { gap: 0.5rem; margin-bottom: 1.5rem; }
.periods a, #print { padding: 0.375rem 0.75rem; border: 1px solid var(--quiet); border-radius: 4px; background: none; color: inherit; text-decoration: none; }
.periods a:hover, #print:hover { border-color: var(--link); color: var(--link); }
.periods a[aria-current] { background: var(--link); border-color: var(--link); color: var(--on-link); }

.top { font-size: clamp(1.375rem, 1rem + 2vw, 2rem); line-height: 1.25; font-weight: 600; max-width: 48rem; text-wrap: balance; }
.note { color: var(--quiet); font-size: 0.9375rem; }
.note + p { margin-top: 1rem; }
.viewer { margin-top: 2rem; }
section { border-top: 1px solid var(--line); margin-top: 1.75rem; padding-top: 1.25rem; }
section > div { margin-top: 0.75rem; }
section > div > :first-child { margin-top: 0; }

.turns { list-style: none; margin: 0; padding: 0; }
.turns li { border-bottom: 1px solid var(--line); padding: 0.375rem 0; }
.turns .time { display: block; }
.turns li > :nth-child(2)::after { content: ","; }
.turns li > :nth-child(2):has(+ :empty)::after { content: none; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; font-weight: 400; vertical-align: baseline; padding: 0.25rem 0.75rem 0.25rem 0; border-bottom: 1px solid var(--line); }
thead th { color: var(--quiet); font-size: 0.9375rem; }
th ~ th, td { text-align: right; padding-right: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
th + th, th + td { width: 6rem; }
th ~ th ~ th, td ~ td { width: 5rem; }
details { margin-top: 0.75rem; }
details th { white-space: nowrap; }
summary { cursor: pointer; }
table + .note { margin-top: 0.5rem; }

svg { display: block; width: 100%; max-width: 26rem; font-size: 12px; }
svg text { fill: var(--quiet); }
svg .title { fill: var(--ink); }
.bar { fill: var(--mark); }
.axis { stroke: var(--quiet); }
.tip { fill: transparent; }
.tip:hover { fill: var(--ink); fill-opacity: 0.08; }
@media (forced-colors: active) { .bar { fill: CanvasText; } svg text { fill: CanvasText; } }

@media screen and (min-width: 48rem) {
  section { display: grid; grid-template-columns: 11rem minmax(0, 1fr); gap: 0 2rem; }
}
@media screen and (min-width: 48rem), print {
  section > div { margin-top: 0.125rem; }
  .turns li { display: grid; grid-template-columns: 11.5rem minmax(0, 1fr) minmax(0, 1.4fr); gap: 0 1rem; }
  .turns li > :nth-child(2)::after { content: none; }
}
/* Later than the rest, so that the chart beside its table is never narrower than its drawing. */
@media screen and (min-width: 58rem), print {
  .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 2.5rem; }
  details { margin-top: 0; }
}
@media print {
  @page { margin: 1.5cm; }
  :root { --paper: #ffffff; --ink: #000000; --quiet: #000000; --line: #999999; --mark: #444444; }
  :root { font-size: 10pt; }
  body { padding: 0; max-width: none; }
  nav, .viewer, details:not([open]) { display: none; }
  h2, h3, h4, thead { break-after: avoid; }
  /* No grid here: WebKit cuts lines of text in half where a page ends inside one. */
  section { display: flow-root; margin-top: 1rem; padding-top: 0.75rem; }
  section > h2 { float: left; width: 11rem; }
  section > div { margin-left: 13rem; }
  li, tr, svg, p { break-inside: avoid; }
  /* A section with a chart of its own is short: it moves whole, so the chart stays with its heading. */
  section:has(> div > svg) { break-inside: avoid; }
  section:last-of-type p + p { break-before: avoid; margin-bottom: 0; }
  section > div > svg { max-width: 20rem; }
}
`;

/** A second press of the sign-in button would find the link used up. Print needs the script, so the page hides it until then. */
export const PAGE_JS = `document.querySelector("form")?.addEventListener("submit", (e) => {
  e.currentTarget.querySelector("button").disabled = true;
});
const printButton = document.querySelector("#print");
if (printButton) {
  printButton.hidden = false;
  printButton.addEventListener("click", () => window.print());
}
`;
