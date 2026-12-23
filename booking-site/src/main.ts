import { parseServiceUrl } from "@irl/shared";
import { systemClock } from "../../service/src/clock";
import { createSite } from "./app";
import { createRelay } from "./relay";

/** What the server's environment says, or a sentence that names what is wrong. */
export function readEnv(env: Record<string, string | undefined>): { url: string; keySha256: string; port: number } {
  const { IRL_SITE_URL: url, IRL_SITE_KEY_SHA256: keySha256, PORT: port = "8790" } = env;
  if (!url) throw new Error("IRL_SITE_URL must hold the public address of the booking page, such as https://lab.example.org/book.");
  try {
    parseServiceUrl(url, { path: true });
  } catch (e) {
    throw new Error((e as Error).message.replace("The IRL service address", "IRL_SITE_URL"));
  }
  if (!/^[0-9a-f]{64}$/.test(keySha256 ?? "")) throw new Error("IRL_SITE_KEY_SHA256 must hold the 64 characters that irl-setup booking-site-key printed.");
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) throw new Error("PORT must be a port number.");
  return { url, keySha256: keySha256!, port: Number(port) };
}

if (import.meta.main) {
  try {
    const { url, keySha256, port } = readEnv(process.env);
    const site = createSite({ url, keySha256, relay: createRelay(systemClock), clock: systemClock });
    // Loopback only: the server's own proxy adds https. A held poll is silent for longer than Bun's default limit.
    const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 60, fetch: (req) => site.fetch(req) });
    console.log(`The booking page of ${url} listens on 127.0.0.1:${server.port}.`);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
