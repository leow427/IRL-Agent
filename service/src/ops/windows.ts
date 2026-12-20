import { win32 } from "node:path";
import type { Run } from "@irl/shared";

/** A Windows program by its absolute path, so that no other folder can supply one of the same name. */
export const system32 = (program: string): string => win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", program);

export const EVENT_SOURCE = "IRL Agent";

/** Writes to the Application log. `eventcreate` accepts IDs 1 to 1000. False when Windows refused. */
export async function writeEvent(run: Run, e: { id: number; type: "INFORMATION" | "WARNING" | "ERROR"; text: string }, signal?: AbortSignal): Promise<boolean> {
  const args = ["/L", "APPLICATION", "/SO", EVENT_SOURCE, "/ID", String(e.id), "/T", e.type, "/D", e.text];
  return (await run(system32("eventcreate.exe"), args, { signal })).status === 0;
}
