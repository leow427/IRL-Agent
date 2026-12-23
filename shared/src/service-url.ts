/** The host names that mean the computer itself. URL.hostname writes the IPv6 one in brackets; a configuration may not. */
export const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** PA-86 and section 10.4: the one address the client contacts. https, or http to a loopback host only. The booking site may have a path. */
export function parseServiceUrl(raw: string, opts: { path?: boolean } = {}): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The IRL service address is not a valid address.");
  }
  if (!(url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)))) throw new Error("The IRL service address must use https.");
  // URL drops an empty "?" or "#", so the raw text is checked for them too.
  if (url.username || url.password || (!opts.path && url.pathname !== "/") || url.search || url.hash || /[?#]/.test(raw))
    throw new Error("The IRL service address must be a scheme, a host and an optional port only.");
  return url;
}
