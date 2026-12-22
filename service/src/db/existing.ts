import { statSync } from "node:fs";
import { openDb, type Db, type OpenDbTestOptions } from "./sqlite";

export const missingDatabase = (file: string) =>
  new Error(
    `The database ${file} is missing or empty. Either data_dir names the wrong folder, or a restore stopped halfway. ` +
      "Correct data_dir, or run irl-setup restore (docs/runbooks/backup-and-restore.md). Only for a new installation, create the database with irl-setup init.",
  );

export const holdsData = (file: string): boolean => (statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 0;

/** Opens the database of an installation, and never creates one: an empty database in its place would look like a loss of every record. */
export function openExistingDb(file: string, testOnly?: OpenDbTestOptions, accept?: (schema: number) => void): Db {
  // Before SQLite opens the file: beside an empty one it deletes the -wal, which can hold the newest changes.
  if (!holdsData(file)) throw missingDatabase(file);
  return openDb(file, testOnly, (schema) => {
    if (schema < 1) throw missingDatabase(file);
    accept?.(schema);
  });
}
