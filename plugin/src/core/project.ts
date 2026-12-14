import { createHash } from "node:crypto";
import type { IrlApi } from "./api";
import type { ClientStorage } from "./file-storage";

/** The storage key of a folder's answer: its path only as a SHA-256. A number is a project, null "Not an IRL project". */
const keyOf = (dir: string) => `project:${createHash("sha256").update(dir).digest("hex")}`;

/**
 * The declared project of each working folder (section 11.4, PA-84). A folder with no answer, or whose project is no
 * longer active, is asked about once per client run, and its requests carry no project until the person answers. The
 * question never holds a request back: a stored project is checked against the active ones in the background, and
 * the gateway ignores one that is no longer active (PA-83).
 */
export function createProjectChoice(d: { api: IrlApi; storage: ClientStorage; ask(a: { directory: string }): void }) {
  const asked = new Set<string>();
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
        if (projects.some((p) => p.id === id)) return;
        archived.set(dir, id);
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
      if (v === null) return null;
      if (typeof v !== "number") return ask(dir), null;
      check(dir, v);
      return archived.get(dir) === v ? null : v;
    },
    /** The person's answer for `dir`: a project, or null for "Not an IRL project". */
    async set(dir: string, projectId: number | null): Promise<void> {
      await d.storage.set(keyOf(dir), projectId);
      archived.delete(dir);
    },
  };
}
