import { html } from "hono/html";

type Html = ReturnType<typeof html>;

/** The shell of every dashboard page. `html` escapes every value put into it (PA-239). */
export const page = (body: Html) => html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IRL Agent</title>
<link rel="stylesheet" href="/dashboard/style.css">
<script src="/dashboard/page.js" defer></script>
</head>
<body>
<main>
<h1>IRL Agent</h1>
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

/** A link that works. The form posts to the page's own address, so the token is written nowhere in the page. */
export const buttonPage = () =>
  page(html`<p>This link opens the dashboard in this browser. It works once.</p>
<form method="post"><button type="submit">Open the dashboard</button></form>`);

/** One text for every reason, so it tells a stranger nothing (PA-236). */
export const plainPage = () =>
  page(
    html`<p>This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.</p>`,
  );
