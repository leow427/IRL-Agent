import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db, type OpenDbTestOptions } from "../../src/db/sqlite";

/** No disk flush per commit: Windows CI flushes take milliseconds each, and a background test commits hundreds of times. */
export const TEST_DB: OpenDbTestOptions = { synchronous: "NORMAL" };

const open = new Set<() => void>();

/** A database file in a fresh temporary directory, because WAL needs a file. */
export function openTestDb(): { db: Db; path: string; dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  const path = join(dir, "test.db");
  const db = openDb(path, TEST_DB);
  const cleanup = () => {
    open.delete(cleanup);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  open.add(cleanup);
  return { db, path, dir, cleanup };
}

/** Closes a test database and opens the same file again, as a restarted service would; the new cleanup removes the directory. */
export function reopenTestDb(old: ReturnType<typeof openTestDb>): ReturnType<typeof openTestDb> {
  open.delete(old.cleanup);
  old.db.close();
  const db = openDb(old.path, TEST_DB);
  const cleanup = () => {
    open.delete(cleanup);
    db.close();
    rmSync(old.dir, { recursive: true, force: true });
  };
  open.add(cleanup);
  return { db, path: old.path, dir: old.dir, cleanup };
}

/** Removes every test database a failed test left open; use as `afterEach(cleanupTestDbs)`. */
export function cleanupTestDbs(): void {
  for (const cleanup of open) cleanup();
}
