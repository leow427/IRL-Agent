import { startBookingSiteLink } from "../../service/src/booking-site/link";
import { issueBrowserCode } from "../../service/src/identity/browsers";
import { createSharingTestContext } from "../../service/test/support/sharing-harness";
import { createSite } from "../src/app";
import { createRelay } from "../src/relay";

export const KEY = "k".repeat(43);
export const KEY_SHA256 = new Bun.CryptoHasher("sha256").update(KEY).digest("hex");

/** The real service and the real site, joined by the real link, on one test clock and without a network. */
export function createLab(url = "https://lab.example.org/book") {
  const t = createSharingTestContext({ config: { booking_site_url: url } });
  const site = createSite({ url, keySha256: KEY_SHA256, relay: createRelay(t.clock), clock: t.clock });
  const connect = (key = KEY) => startBookingSiteLink(t.ctx, { url, key, fetchImpl: (async (to: string, init: RequestInit) => site.fetch(new Request(to, init))) as unknown as typeof fetch });
  return { t, site, url, connect, code: (deviceId: number) => issueBrowserCode(t.ctx, deviceId).code };
}
export type Lab = ReturnType<typeof createLab>;

/** A browser as far as the site can tell: it keeps cookies, follows redirects and fills in the forms of the page it is on. */
export function createBrowser(lab: Pick<Lab, "site" | "url">) {
  const { origin } = new URL(lab.url);
  let cookie = "";
  let html = "";
  async function go(path: string, init: { method?: string; body?: URLSearchParams; origin?: string } = {}): Promise<Response> {
    const res = await lab.site.fetch(
      new Request(new URL(path, lab.url), { method: init.method, body: init.body, headers: { ...(cookie ? { cookie } : {}), ...(init.body ? { origin: init.origin ?? origin } : {}) } }),
    );
    const set = res.headers.get("set-cookie");
    if (set) cookie = /Max-Age=0/.test(set) ? "" : set.split(";")[0]!;
    if (res.status === 303) return go(res.headers.get("location")!);
    html = await res.clone().text();
    return res;
  }
  /** Sends the form with this action as the page filled it in, with `over` typed or chosen. */
  function submit(action: string, over: Record<string, string> = {}, from?: string): Promise<Response> {
    const form = [...html.matchAll(/<form method="post" action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].find((m) => m[1]!.endsWith(`/${action}`));
    if (!form) throw new Error(`The page has no form for ${action}: ${html}`);
    const fields: Record<string, string> = {};
    for (const m of form[2]!.matchAll(/<input ([^>]*)>/g)) fields[/name="([^"]+)"/.exec(m[1]!)![1]!] = /value="([^"]*)"/.exec(m[1]!)?.[1] ?? "";
    for (const m of form[2]!.matchAll(/<select [^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) fields[m[1]!] = /<option value="([^"]*)" selected/.exec(m[2]!)?.[1] ?? "";
    for (const name of Object.keys(over)) if (!(name in fields)) throw new Error(`The form for ${action} has no field ${name}`);
    return go(form[1]!, { method: "POST", body: new URLSearchParams({ ...fields, ...over }), origin: from });
  }
  return { go, submit, html: () => html, cookie: () => cookie, setCookie: (c: string) => void (cookie = c), text: () => html.replace(/<(head|select)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
}
