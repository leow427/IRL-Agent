/** `irl report` (PA-517): a problem report from a terminal, for when `irl` does not start. */
import { readFileSync } from "node:fs";
import { release } from "node:os";
import { join, resolve } from "node:path";
import { REPORT_TEXT_MAX, reportDetails } from "../../shared/src/report";
import { limited, TIMED_OUT } from "../../shared/src/run";
import { parseServiceUrl } from "../../shared/src/service-url";
import { holds, type InstallRecord, opencodeName, readRecord } from "./home";
import type { InstallerDeps } from "./install";

export const WHAT_HAPPENED = "What happened? Write it or paste it, without code, prompts or passwords. End with a line that holds only a dot.";
export const SEND_QUESTION = "Send this to the lab's admins? The workstation keeps it with your name. [y/N]";
/** How long the check of OpenCode and the sending may take, each. */
const LIMIT_MS = 15_000;
/** A terminal that was closed answers with empty lines for good, so the reading ends at some point. */
const LINES_MAX = 10_000;

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** The plugin's state file: the device key, and whom the lab names for help. */
function stored(home: string): { device?: unknown; support_contact?: unknown } {
  try {
    return JSON.parse(read(join(home, "data/irl/state.json")) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Whether this installation is whole, and whether its OpenCode runs at all. */
async function checkInstallation(deps: InstallerDeps, home: string, record: InstallRecord | null): Promise<string[]> {
  if (record === null) return ["Installation: its record is missing or cannot be read"];
  const platform = deps.platform ?? process.platform;
  const folders = { XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state"), XDG_CACHE_HOME: join(home, "cache"), OPENCODE_CONFIG_DIR: join(home, "config") };
  deps.print("Checking whether OpenCode starts…");
  const { status } = await limited(deps.check, deps.checkLimitMs ?? LIMIT_MS)(join(home, "opencode", record.opencode, opencodeName(platform)), ["--version"], { env: folders });
  return [
    `Installation: ${holds(home, record, platform) ? "complete" : "files are missing"}`,
    `opencode --version: ${status === 0 ? "works" : status === TIMED_OUT ? "does not answer" : `fails with exit code ${status}`}`,
  ];
}

/** Sends the report, and returns why it was not taken, or null. */
async function send(deps: InstallerDeps, service: string, key: string, body: { text: string; details: string }): Promise<string | null> {
  try {
    const res = await deps.fetch(
      // The service never redirects, so a redirect leads to somebody else, who must not get the key.
      new Request(new URL("/api/client/reports", parseServiceUrl(service)), {
        method: "POST",
        redirect: "manual",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(LIMIT_MS),
      }),
    );
    if (res.status === 201) return null;
    const message = ((await res.json().catch(() => null)) as { error?: { message?: unknown } } | null)?.error?.message;
    return typeof message === "string" ? message : `The lab service answered with HTTP ${res.status}.`;
  } catch {
    return "The lab service did not answer. Check that this computer is on the makerspace Wi-Fi.";
  }
}

/**
 * Asks what happened, shows everything, and sends it after a yes, with the key of this computer's sign-in. When it cannot
 * be sent, the person passes the lines on. Nothing here needs OpenCode or the plugin.
 */
export async function report(deps: InstallerDeps): Promise<number> {
  const home = resolve(deps.home);
  const { device, support_contact: contact } = stored(home);
  const whom = typeof contact === "string" ? contact : "an admin of the lab";
  if (!deps.terminal) {
    deps.print(`irl report asks questions, so run it in a terminal. For help, ask: ${whom}`);
    return 1;
  }
  let record: InstallRecord | null = null;
  try {
    record = readRecord(home);
  } catch {}
  deps.print(WHAT_HAPPENED);
  // Only a dot ends the text: an error message that is pasted can hold empty lines, and the lines that are not read here
  // would answer the next question and then run in the person's shell.
  const lines: string[] = [];
  for (let line: string; lines.length < LINES_MAX && (line = await deps.prompt(">")).trim() !== "."; ) lines.push(line);
  // Keys such as the arrows leave control characters in a line.
  const text = lines.map((l) => l.replace(/\p{Cc}/gu, " ").trimEnd()).join("\n").trim().slice(0, REPORT_TEXT_MAX);
  if (text === "") {
    deps.print("No report was made.");
    return 1;
  }
  const details = reportDetails({
    version: record?.version ?? deps.pin.irl_version,
    opencode: record?.opencode ?? deps.pin.opencode.version,
    platform: deps.platform ?? process.platform,
    release: release(),
    arch: deps.arch ?? process.arch,
    env: deps.env ?? {},
    more: ["Sent with irl report", ...(await checkInstallation(deps, home, record))],
    failures: read(join(home, "data/irl/failures.log")),
  });
  for (const line of ["", text, "", ...details.split("\n"), ""]) deps.print(line);

  let refusal: string;
  if (record === null) refusal = "This installation does not say where the lab service is.";
  else if (typeof device !== "string") refusal = "This computer is not signed in to IRL Agent.";
  else {
    if ((await deps.prompt(SEND_QUESTION)).trim().toLowerCase() !== "y") {
      deps.print("The report was not sent.");
      return 1;
    }
    const why = await send(deps, record.service_url, device, { text, details });
    if (why === null) {
      deps.print("Your report was sent. Thank you.");
      return 0;
    }
    refusal = why;
  }
  deps.print(`The report was not sent. ${refusal}`);
  deps.print(`Copy the lines above and give them to: ${whom}`);
  return 1;
}
