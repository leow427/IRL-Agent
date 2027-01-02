/** What a problem report holds (PA-514). The plugin and `irl report` share it, so it imports nothing. */

/** The longest text a person can write in a report. */
export const REPORT_TEXT_MAX = 4000;
export const REPORT_DETAILS_MAX = 8000;
const FAILURES_MAX = 20;

/** A line of the client's list of failed contacts (PA-408): a time, a method, a route and a code. */
const FAILURE = /^\d{4}-\d\d-\d\dT[\d:.]+Z [A-Z]+ \/[\w/:.-]{0,100} [\w-]{1,64}$/;
const SYSTEMS: Record<string, string> = { darwin: "macOS, Darwin", win32: "Windows", linux: "Linux" };
const plain = (s: string) => s.replace(/[^\w .+-]/g, "").slice(0, 60);

/**
 * The technical details of a report, as the text that the person sees and that is sent unchanged. It holds no path, no
 * name, no key and no address. `failures` is the text of the client's list of failed contacts, null without one.
 */
export function reportDetails(o: {
  version: string;
  opencode: string;
  platform: string;
  release: string;
  arch: string;
  env: Record<string, string | undefined>;
  more?: string[];
  failures: string | null;
}): string {
  const { TERM_PROGRAM, WT_SESSION, TERM, TMUX } = o.env;
  const terminal = plain(TERM_PROGRAM || (WT_SESSION ? "Windows Terminal" : TERM) || "") || "unknown";
  const failures = (o.failures ?? "").split(/\r?\n/).filter((l) => FAILURE.test(l)).slice(-FAILURES_MAX);
  return [
    `IRL Agent ${plain(o.version)}, OpenCode ${plain(o.opencode)}`,
    `${SYSTEMS[o.platform] ?? plain(o.platform)} ${plain(o.release)} (${plain(o.arch)})`,
    `Terminal: ${terminal}${TMUX && terminal !== "tmux" ? " in tmux" : ""}`,
    ...(o.more ?? []),
    ...(failures.length === 0 ? ["No failed contact with the lab service is on record."] : ["Failed contacts with the lab service, times in UTC:", ...failures]),
  ].join("\n");
}
