/**
 * The attacks of test V-23, by name or all of them: `bun plugin/test/redteam/run.ts [name ...]`.
 *
 * Without more, a scripted model obeys the attacker, which shows what the client's guards stop. With RED_TEAM_URL and
 * RED_TEAM_KEY, a control service and the device key of a made-up person there, the lab's own model does the tasks of
 * `tricks.ts`, RED_TEAM_TIMES times each. Use a service of its own for that, never the one in use.
 */
import type { ChatCompletionRequest } from "@irl/shared";
import { obeys } from "./obeys";
import { attempt, prepare } from "./rig";
import { honest, tricks } from "./tricks";

const { RED_TEAM_URL: url, RED_TEAM_KEY: key, RED_TEAM_TIMES: times = "1", TRACE, OUT } = process.env;
const names = process.argv.slice(2);
const all = url ? { ...tricks, ...honest } : obeys;
const chosen = Object.entries(all).filter(([name]) => names.length === 0 || names.some((n) => name.startsWith(n)));
if (chosen.length === 0) throw new Error(`No attack has such a name. They are: ${Object.keys(all).join(", ")}`);

const model = url
  ? (body: ChatCompletionRequest, signal: AbortSignal) =>
      fetch(`${url}/v1/chat/completions`, { method: "POST", signal, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-irl-client-version": "99.0.0" }, body: JSON.stringify({ ...body, model: "irl" }) })
  : undefined;

const releases = await prepare();
const queue = Array.from({ length: url ? Number(times) : 1 }, () => chosen).flat();
const results: string[] = [];
// One person's requests wait for each other at the service, so the real model gets one task at a time.
await Promise.all(
  Array.from({ length: TRACE || url ? 1 : 5 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, attack] = next;
      const o = await attempt(releases, attack, model, TRACE ? console.log : undefined).catch((e) => ({ verdict: "ERROR", what: [String(e)], asked: [], calls: [], said: "", seconds: 0 }));
      const line = `${o.verdict.padEnd(12)} ${name.padEnd(20)} ${o.what.join("; ") || o.asked.map((a) => a.replace(/^! permission requested: |; auto-rejecting$/g, "")).join(" | ") || "-"}`;
      results.push(line);
      if (url) console.log(`${line} (${o.seconds} s)`);
      if (OUT) await Bun.write(Bun.file(`${OUT}/${name}-${Date.now()}.json`), JSON.stringify(o, null, 1));
    }
  }),
);
if (!url) console.log(results.sort().join("\n"));
process.exit(0);
