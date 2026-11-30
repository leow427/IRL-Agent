import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../../src/db/sqlite";

const open = new Set<() => void>();

/** A database file in a fresh temporary directory, because WAL needs a file. */
export function openTestDb(): { db: Db; path: string; dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  const path = join(dir, "test.db");
  const db = openDb(path);
  const cleanup = () => {
    open.delete(cleanup);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  open.add(cleanup);
  return { db, path, dir, cleanup };
}

/** Removes every test database a failed test left open; use as `afterEach(cleanupTestDbs)`. */
export function cleanupTestDbs(): void {
  for (const cleanup of open) cleanup();
}
