import { html } from "hono/html";

type Html = ReturnType<typeof html>;

/** The name in the letters of OpenCode's start screen, on a grid of 33 by 9 squares. */
export const LOGO = html`<svg class="logo" viewBox="0 0 33 9" role="img" aria-label="IRL Agent" shape-rendering="crispEdges">
<path class="dim" d="M0 0h1v1h-1zM0 2h1v5h-1zM2 2h3v1h-3zM2 3h1v4h-1zM6 0h1v7h-1z"/>
<path d="M10 2h4v1h-4zM13 3h1v1h-1zM10 4h4v1h-4zM10 5h1v1h-1zM13 5h1v1h-1zM10 6h4v1h-4zM15 2h4v1h-4zM15 3h1v3h-1zM18 3h1v3h-1zM15 6h4v1h-4zM18 7h1v1h-1zM15 8h4v1h-4zM20 2h4v1h-4zM20 3h1v1h-1zM23 3h1v1h-1zM20 4h4v1h-4zM20 5h1v1h-1zM20 6h4v1h-4zM25 2h4v1h-4zM25 3h1v4h-1zM28 3h1v4h-1zM30 0h1v2h-1zM30 2h3v1h-3zM30 3h1v3h-1zM30 6h3v1h-3z"/>
</svg>`;

/** The shell of every dashboard page. `html` escapes every value put into it (PA-239). */
export const page = (body: Html, gate = false) => html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IRL Agent</title>
<link rel="stylesheet" href="/dashboard/style.css">
<script src="/dashboard/page.js" defer></script>
</head>
<body>
<main${gate ? html` class="gate"` : ""}>
<h1>${LOGO}</h1>
${body}
</main>
</body>
</html>
`;

/**
 * A person's or project's name, as text only, never in an attribute or an SVG. The bidirectional controls go, because
 * one of them can end the isolate of <bdi> and another then reverse the text after it.
 */
export const nameText = (name: string) => html`<bdi>${name.replace(/[\u202a-\u202e\u2066-\u2069]/g, "")}</bdi>`;

/** The centered start screen, for a browser that is not signed in. */
const startScreen = (body: Html) => page(html`<div class="box">${body}</div>`, true);

/** A link that works. The form posts to the page's own address, so the token is written nowhere in the page. */
export const buttonPage = () =>
  startScreen(html`<p>This link opens the dashboard in this browser. It works once.</p>
<form method="post"><button type="submit">Open the dashboard</button></form>`);

/** One text for every reason, so it tells a stranger nothing (PA-236). */
export const plainPage = () =>
  startScreen(
    html`<p>This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.</p>`,
  );
