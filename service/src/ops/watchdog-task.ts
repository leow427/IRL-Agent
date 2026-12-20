import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "@irl/shared";
import { watchdogFolder } from "./watchdog";
import { system32 } from "./windows";

export const WATCHDOG_TASK = "IRL Agent watchdog";

const escapeXml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * The scheduled task (PA-308). The time trigger lies in the past and repeats every minute without an end, so the task
 * runs from its installation on. The boot trigger covers the first minute after a start.
 */
export const watchdogTaskXml = (program: string, configPath: string): string => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Restarts Basalt when the model does not come back by itself.</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>
    <TimeTrigger>
      <Repetition>
        <Interval>PT1M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2026-01-01T00:00:00Z</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled>
    <ExecutionTimeLimit>PT5M</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(program)}</Command>
      <Arguments>${escapeXml(`--config "${configPath}"`)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;

/** Installs the task, or replaces it. Both paths must be absolute. The file stays in admin_dir\watchdog. */
export async function installWatchdogTask(run: Run, o: { program: string; configPath: string; adminDir: string }): Promise<void> {
  const file = join(watchdogFolder(o.adminDir), "task.xml");
  rmSync(file, { force: true });
  // schtasks reads UTF-16 with a byte order mark.
  writeFileSync(file, Buffer.from(`\uFEFF${watchdogTaskXml(o.program, o.configPath)}`, "utf16le"), { flag: "wx" });
  const r = await run(system32("schtasks.exe"), ["/Create", "/F", "/TN", WATCHDOG_TASK, "/XML", file]);
  if (r.status !== 0) throw new Error(`The scheduled task "${WATCHDOG_TASK}" could not be installed. ${r.stderr.trim()}`);
}
