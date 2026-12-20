/** The dashboard's style sheet and script, as text. They hold no data, and the pages hold no inline copy of either (PA-235). */
export const STYLE_CSS = `:root { color-scheme: light dark; }
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 60rem; margin: 0 auto; padding: 1.5rem 1rem; }
h1 { font-size: 1.5rem; }
button { font: inherit; padding: 0.75rem 1.25rem; cursor: pointer; }
`;

/** A second press would find the link used up. */
export const PAGE_JS = `document.querySelector("form")?.addEventListener("submit", (e) => {
  e.currentTarget.querySelector("button").disabled = true;
});
`;
