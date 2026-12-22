import { expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Run, type RunResult, spawnRun } from "@irl/shared";
import { system32 } from "../../src/ops/windows";
import { SERVICE_ACCOUNT, serviceSid } from "../../src/ops/windows-service";

export const ADMINISTRATORS = "S-1-5-32-544";
export const PERSON = "S-1-5-21-1-2-3-1001";
export const PERSON_NAME = "WORKSTATION\\person";
/** Another person's account. */
export const OTHER = "S-1-5-21-1-2-3-1002";
export const OTHER_NAME = "WORKSTATION\\other";
export const SERVICE_SID = serviceSid("irl-agent");
export const CLOSED = "D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)";
/** What a folder has that nobody set up: other accounts may read it and create files in it. */
const INHERITED = "D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;SY)(A;OICIID;0x1200a9;;;BU)(A;CIID;0x100116;;;BU)";
const SIDS: Record<string, string> = { BA: ADMINISTRATORS, SY: "S-1-5-18", BU: "S-1-5-32-545", AU: "S-1-5-11", CO: "S-1-3-0" };
/** The allow entries that count for the folder itself, as GetAccessRules gives them. */
const rules = (sddl: string) =>
  [...sddl.matchAll(/\(A;(\w*);(\w+);;;([\w-]+)\)/g)]
    .filter(([, flags]) => !flags!.includes("IO"))
    .map(([, , mask, sid]) => `${SIDS[sid!] ?? sid}:${mask === "FA" ? 0x1f01ff : mask === "FR" ? 0x120089 : Number(mask)}`)
    .join(",");

/**
 * The parts of Windows that install-release asks: one service, the permissions of folders, and the programs it runs.
 * Exit statuses are low bytes, as Bun reports them. ssh-keygen is the real one. Nothing else leaves this process.
 */
export function fakeWindows() {
  const w = {
    service: null as { state: string; start: string; account: string } | null,
    /** Folders whose owner or permissions are not those of a new folder of the person. */
    access: new Map<string, { owner: string; sddl: string }>(),
    /** What changed Windows, in order. */
    changes: [] as string[],
    clock: Date.UTC(2026, 11, 20, 15),
    startedAt: null as number | null,
    /** Basalt's scheduled tasks, by name, with the XML that Windows gives for each. */
    tasks: new Map([["Basalt", "<Task><Settings><Enabled>true</Enabled></Settings></Task>"]]),
    /** Whether a started service comes up. */
    healthy: true,
    /** How often the state stays pending after a stop. */
    pending: 0,
    /** Set to act when a change is made, for example to fail it by returning a status. */
    on: (_change: string): number | void => {},
    run: (async (cmd, args, o) => {
      const result = (status: number, ...lines: string[]): RunResult => ({ status, stdout: lines.map((line) => `${line}\r\n`).join(""), stderr: "" });
      const change = (name: string): number => {
        w.changes.push(name);
        return w.on(name) ?? 0;
      };
      if (cmd === system32("WindowsPowerShell\\v1.0\\powershell.exe")) {
        const text = args.at(-1)!;
        if (text.includes('"')) throw new Error("a double quote does not survive the command line");
        if (text.includes("Win32_Service")) {
          if (!w.service) return result(0, "absent");
          const answer = result(0, w.service.state, w.service.start, w.service.account, "end");
          if (w.service.state === "Stop Pending" && w.pending-- <= 0) w.service.state = "Stopped";
          return answer;
        }
        if (text.includes("GetAccessControl")) {
          const folders = o!.env!.IRL_FOLDERS!.split("|");
          return result(0, PERSON, ...folders.map((dir) => {
            const { owner, sddl } = w.access.get(dir) ?? { owner: PERSON, sddl: INHERITED };
            return `${owner} ${rules(sddl)} ${sddl}`;
          }));
        }
        if (text.includes("NTAccount")) return result(0, ...o!.env!.IRL_SIDS!.split(",").map((sid) => ({ [PERSON]: PERSON_NAME, [OTHER]: OTHER_NAME })[sid] ?? sid));
        if (text.includes("CreateDirectory")) {
          const { IRL_FOLDER: dir, IRL_ACCESS: access } = o!.env!;
          const status = change(`create ${basename(dir!)}`);
          if (status) return result(status);
          // Silent when the folder is there already, as in .NET.
          if (!existsSync(dir!)) {
            mkdirSync(dir!);
            w.access.set(dir!, { owner: ADMINISTRATORS, sddl: access!.replace(/^O:BA/, "") });
          }
          return result(0, "done");
        }
        if (text.includes("SetAccessControl")) {
          const { IRL_FOLDER: dir, IRL_ACCESS: access } = o!.env!;
          const status = change(`access ${basename(dir!)}${access!.includes(SERVICE_SID) ? " with the service" : ""}`);
          if (status) return result(status);
          w.access.set(dir!, { owner: ADMINISTRATORS, sddl: access!.replace(/^O:BA/, "") });
          return result(0, "done");
        }
      }
      if (cmd === system32("sc.exe")) {
        const [verb, name, ...rest] = args;
        if (name !== "irl-agent") throw new Error(`another service: ${name}`);
        const status = change([verb, ...rest].join(" "));
        if (status) return result(status);
        if (!w.service) return result(1060 & 255);
        if (verb === "config") {
          const value = (key: string) => rest[rest.indexOf(key) + 1];
          if (rest.includes("start=")) w.service.start = { auto: "Auto", disabled: "Disabled" }[value("start=")!]!;
          if (rest.includes("obj=")) w.service.account = value("obj=")!;
        } else if (verb === "stop") {
          if (w.service.state === "Stopped") return result(1062 & 255);
          if (w.service.state !== "Running") return result(1061 & 255);
          w.service.state = "Stop Pending";
        } else if (verb === "start") {
          if (w.service.start === "Disabled") return result(1058 & 255);
          if (w.service.account !== SERVICE_ACCOUNT) throw new Error("started under another account");
          w.service.state = "Running";
          w.startedAt = w.clock;
        }
        return result(0);
      }
      if (basename(cmd) === "irl-agent.exe" && args.join() === "install") {
        if (!existsSync(cmd) || !readdirSync(join(cmd, "..")).includes("irl-agent.xml")) throw new Error("WinSW is not there");
        const status = change("winsw install");
        if (!status) w.service = { state: "Stopped", start: "Manual", account: "LocalSystem" };
        return result(status);
      }
      if (cmd === system32("eventcreate.exe")) return result(change("event source"));
      if (cmd === system32("schtasks.exe") && args[0] === "/Query") {
        expect(args).toEqual(["/Query", "/TN", args[2]!, "/XML"]);
        const xml = w.tasks.get(args[2]!);
        return xml === undefined ? result(1) : result(0, xml);
      }
      if (cmd === system32("schtasks.exe")) return result(change("watchdog task"));
      if (cmd === system32("OpenSSH\\ssh-keygen.exe")) return spawnRun("ssh-keygen", args, o);
      throw new Error(`unexpected program ${cmd}`);
    }) as Run,
  };
  return w;
}
