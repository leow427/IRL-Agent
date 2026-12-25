/** The locks that let one program at a time write in IRL_HOME. */
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { removeIfFree } from "../../shared/src/files";
import type { Host } from "./setup";

const isBusy = (e: unknown) => (e as { code?: string }).code === "SQLITE_BUSY";

/** Whether files in this folder can be locked. SQLite calls a lock busy also when the file system has no lock service. */
function canLock(folder: string): boolean {
  const path = join(folder, `irl-update.${randomUUID()}`);
  const db = new Database(path);
  try {
    db.run("BEGIN IMMEDIATE");
    return true;
  } catch (e) {
    if (!isBusy(e)) throw e;
    return false;
  } finally {
    db.close();
    removeIfFree(path);
  }
}

/**
 * Lets one update at a time work in IRL_HOME. SQLite's lock ends with its process, so a crash leaves none behind.
 * `waited` says that another update has just ended. In a folder that cannot lock, only an update that a person started
 * goes on. The files lie beside the keys, a folder that no update replaces.
 *
 * There are two locks, always taken in this order. irl-update --auto ("start") holds the first while its installer runs,
 * also that of release 0.7.0. The process that writes holds the second, because that installer goes on when its
 * irl-update is killed. So the installer ("installer") takes only the second, and its irl-update only waits until the
 * second is free. A command of a person ("person") writes by itself and holds both.
 */
export async function locked<T>(deps: Pick<Host, "print">, home: string, by: "person" | "start" | "installer", work: (waited: boolean) => Promise<T>): Promise<T> {
  const folder = join(home, "trust");
  mkdirSync(folder, { recursive: true });
  const held: Database[] = [];
  let waited = false;
  try {
    for (const name of by === "installer" ? ["irl-install.lock"] : ["irl-update.lock", "irl-install.lock"]) {
      const db = new Database(join(folder, name));
      held.push(db);
      for (;;) {
        try {
          db.run("BEGIN IMMEDIATE");
          break;
        } catch (e) {
          if (!isBusy(e)) throw e;
          if (!waited && !canLock(folder)) {
            if (by !== "person") throw new Error("The folder of IRL Agent cannot lock files, so it does not update by itself. Run irl-update.");
            return await work(false);
          }
          if (!waited) deps.print("Another window is updating IRL Agent. This one waits for it. Press Ctrl+C to stop waiting.");
          waited = true;
          await Bun.sleep(100);
        }
      }
    }
    if (by === "start") held.pop()!.close();
    return await work(waited);
  } finally {
    for (const db of held) db.close();
  }
}
