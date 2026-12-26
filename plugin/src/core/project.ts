import { createHash } from "node:crypto";
import type { IrlApi } from "./api";
import type { ClientStorage } from "./file-storage";

/** The storage key of a folder's answer: its path only as a SHA-256. A number is a project, null "Not an IRL project". */
const keyOf = (dir: string) => `project:${createHash("sha256").update(dir).digest("hex")}`;

/**
 * The declared project of each working folder (section 11.4, PA-84). A folder with no answer, or whose project is no
 * longer active, is asked about once per client run, and its requests carry no project until the person answers. The
 * question never holds a request back, and comes only once the request is answered, so it never covers one that waits
 * for the machine. A stored project is checked against the active ones in the background, and the gateway ignores one
 * that is no longer active (PA-83).
 */
export function createProjectChoice(d: { api: IrlApi; storage: ClientStorage; ask(a: { directory: string }): void }) {
  const asked = new Set<string>();
  /** What each folder's last request read, or the person's answer since. */
  const last = new Map<string, unknown>();
  /** The folders whose stored project was checked in this run, and the project found archived in each. */
  const checked = new Set<string>();
  const archived = new Map<string, number>();

  const ask = (directory: string) => {
    if (asked.has(directory)) return;
    asked.add(directory);
    d.ask({ directory });
  };
  function check(dir: string, id: number): void {
    if (checked.has(dir)) return;
    checked.add(dir);
    d.api.projects().then(
      ({ projects }) => {
        // The person answered meanwhile.
        if (last.get(dir) !== id) return;
        if (projects.some((p) => p.id === id)) return void archived.delete(dir);
        archived.set(dir, id);
        // Checked at each request from now on, because an admin can make it active again.
        checked.delete(dir);
        ask(dir);
      },
      // Checked again at the folder's next request.
      () => void checked.delete(dir),
    );
  }

  return {
    /** The project to declare for a request in `dir`, or null. */
    async forDirectory(dir: string): Promise<number | null> {
      const v = await d.storage.get(keyOf(dir));
      last.set(dir, v);
      return typeof v !== "number" || archived.get(dir) === v ? null : v;
    },
    /** A request of `dir` was answered: asks about the folder if needed. */
    answered(dir: string): void {
      const v = last.get(dir);
      if (typeof v === "number") check(dir, v);
      else if (v !== null) ask(dir);
    },
    /** The person's answer for `dir`: a project, or null for "Not an IRL project". */
    async set(dir: string, projectId: number | null): Promise<void> {
      await d.storage.set(keyOf(dir), projectId);
      last.set(dir, projectId);
      archived.delete(dir);
    },
  };
}
