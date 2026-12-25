import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { rename } from "@irl/shared";
import { isInside, loadConfig, type ServiceConfig } from "../config";
import { MIGRATIONS } from "../db/migrations";
import { type Db, openBytes, openReadOnly } from "../db/sqlite";
import { DB_FILE } from "../main";
import { appendAudit, checkAuditChain } from "../records/audit";
import { readStudentIdKey, STUDENT_ID_KEY_FILE } from "../secrets";
import { toStamp } from "./admin-files";
import { keyId, keysBackupName } from "./backup";
import { DB_SUFFIXES, type InstallDeps, messageOf, requireQuietPorts } from "./install-release";
import { checkOwners, isClosed, isOrdinaryFile, managedFolders, requireRealFolder } from "./managed-folders";
import { queryService, readInstalled, SERVICE_NAME, setStartType, WINSW_REMEDY } from "./windows-service";

type Write = (text: string) => void;

const count = (db: Db, table: string) => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

/**
 * The database of a decrypted backup, checked, in memory. The file is read once and never opened as a database, so
 * nothing is written beside it, and what was checked is what a restore puts in place.
 * `brokenAt` is the first entry at which its audit chain is broken.
 * shortcut: holds the whole database in memory, as a backup does.
 */
function openCopy(file: string): { db: ReturnType<typeof openBytes>; summary: string; brokenAt: number | undefined } {
  const bytes = readFileSync(file);
  if (bytes.toString("latin1", 0, 16) !== "SQLite format 3\0") throw new Error("The file is not a database. A backup is decrypted first, on a key holder's machine.");
  for (const suffix of ["-wal", "-journal"])
    if (lstatSync(file + suffix, { throwIfNoEntry: false })?.size) throw new Error(`${file}${suffix} lies beside the file, so the file alone is not the whole database.`);
  const db = openBytes(bytes);
  try {
    const pragma = (name: string) => Number(Object.values(db.get<Record<string, number>>(`PRAGMA ${name}`)!)[0]);
    // SQLite reads a file that lost part of its last page as if the rest were zeros, and can call it intact.
    if (pragma("page_count") * pragma("page_size") !== bytes.length) throw new Error("The file is not complete.");
    if (db.get<{ integrity_check: string }>("PRAGMA integrity_check")?.integrity_check !== "ok") throw new Error("The database is damaged.");
    const schema = pragma("user_version");
    if (schema < 1) throw new Error("The database is not one of this service.");
    if (schema > MIGRATIONS.length) throw new Error(`The database has schema ${schema}, which is newer than this release (${MIGRATIONS.length}). Use the irl-setup of a newer release.`);
    const { checked, brokenIds } = checkAuditChain(db);
    const chain = brokenIds.length === 0 ? "ok" : `BROKEN at entry ${brokenIds.slice(0, 5).join(", ")}${brokenIds.length > 5 ? ` and ${brokenIds.length - 5} more` : ""}`;
    const last = db.get<{ at: number }>("SELECT at FROM audit_log ORDER BY id DESC LIMIT 1");
    const newest = last ? `${new Date(last.at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "none";
    const summary =
      `schema ${schema} (this release ${MIGRATIONS.length}), integrity ok, audit chain ${chain} (${checked} entries), ` +
      `${count(db, "users")} accounts, ${count(db, "devices")} devices, newest audit entry ${newest}.`;
    return { db, summary, brokenAt: brokenIds[0] };
  } catch (e) {
    db.close();
    throw e;
  }
}

const CHAIN_FLAG = "--allow-broken-chain";
const CHAIN_HELP = `"A broken audit chain" in docs/runbooks/backup-and-restore.md`;

/** `irl-setup verify-backup`: checks a decrypted copy and changes nothing. Returns the exit code, 3 when only the audit chain is broken. */
export function verifyBackup(file: string, write: Write): 0 | 1 | 3 {
  try {
    const { db, summary, brokenAt } = openCopy(resolve(file));
    db.close();
    write(`Backup check: ${summary}\n`);
    if (brokenAt === undefined) return 0;
    write(`The backup is complete and can be read, but its audit log was changed or damaged. A restore refuses it without ${CHAIN_FLAG}. Read ${CHAIN_HELP} first.\n`);
    return 3;
  } catch (e) {
    write(`Backup check failed: ${messageOf(e)}\n`);
    return 1;
  }
}

const isSame = (a: string, b: string | undefined) => b !== undefined && isInside(a, b) && isInside(b, a);

/** Whether the configuration's database is that of the installed service. Throws when that cannot be told, or only a part is. */
async function isInstalledService(d: InstallDeps, config: ServiceConfig, configPath: string): Promise<boolean> {
  if (!(await queryService(d.run))) return false;
  let theirs: ServiceConfig;
  let theirPath: string;
  try {
    const installed = readInstalled(d.installRoot);
    if (!installed) throw new Error(`The file of WinSW that names it is missing. ${WINSW_REMEDY}`);
    theirPath = installed.configPath;
    requireRealFolder("The configuration folder", dirname(theirPath));
    theirs = loadConfig(theirPath);
  } catch (e) {
    throw new Error(`The service ${SERVICE_NAME} is installed, but its configuration cannot be read, so this command cannot tell whether the database is in use. ${messageOf(e)}`);
  }
  if (isSame(config.data_dir, theirs.data_dir)) {
    if (!isSame(config.secrets_dir, theirs.secrets_dir) || !isSame(config.admin_dir!, theirs.admin_dir))
      throw new Error(`This is the database of the installed service, but secrets_dir or admin_dir is another folder than in ${theirPath}. Use that configuration.`);
    return true;
  }
  // A drill that kept one folder of the real configuration would replace the lab's student ID key.
  for (const name of ["data_dir", "secrets_dir", "admin_dir"] as const) {
    const dir = config[name]!;
    const shared = managedFolders(theirs, theirPath).find((f) => isInside(f.dir, dir) || isInside(dir, f.dir));
    if (shared) throw new Error(`${name}: ${dir} overlaps ${shared.dir} of the installed service. A drill needs folders of its own.`);
  }
  return false;
}

/** Refuses a folder behind a link, one that another account made or could replace, and one that lets others in. */
async function checkFolders(d: InstallDeps, config: ServiceConfig, configPath: string, installed: boolean): Promise<void> {
  const folders = managedFolders({ ...config, logs_dir: undefined, install_dir: undefined, backup: undefined }, configPath);
  for (const f of folders) requireRealFolder(f.name, f.dir);
  const access = await checkOwners(d.run, folders);
  for (const { name, dir, rights } of folders) {
    const { sddl } = access.get(dir)!;
    if (!isClosed(sddl) && !isClosed(sddl, rights))
      throw new Error(
        `${name}: ${dir} must let in only Administrators, SYSTEM and, where it needs the folder, the service account. ` +
          (installed
            ? 'Follow items 1 and 2 of "Repairing a folder that is already set up" in docs/runbooks/workstation-install.md, then run the restore again, not install-release.'
            : "For a drill, make new folders with the command in docs/runbooks/backup-and-restore.md. Otherwise close the folder as Step 8 of docs/runbooks/workstation-install.md describes, then run the restore again."),
      );
  }
}

/** Creates a file, which must not exist, and returns once it is on the disk. */
function writeNewFile(file: string, data: Uint8Array): void {
  const fd = openSync(file, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function moveAside(file: string, to: string): void {
  try {
    rename(file, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw new Error(`${file} could not be moved. Another program may be using it. ${messageOf(e)}`);
    // admin_dir may lie on another drive.
    try {
      writeNewFile(to, readFileSync(file));
      unlinkSync(file);
    } catch (e) {
      // Half a copy, or a second whole one, must not be taken for the replaced file.
      if (existsSync(file)) rmSync(to, { force: true });
      throw e;
    }
  }
}

/** As the runbooks stop the service. Without the first part, Windows or the watchdog could start it again. */
const STOP = `sc.exe config ${SERVICE_NAME} start= disabled; Stop-Service ${SERVICE_NAME}`;

/** `irl-setup restore`: puts a decrypted backup in the place of the database (Phase 5 plan, Task 10). Returns the exit code. */
export async function restoreDatabase(o: { configPath: string; from: string; keys?: string; allowBrokenChain?: boolean }, d: InstallDeps, write: Write): Promise<0 | 1> {
  let advice = "";
  let copy: ReturnType<typeof openCopy>["db"] | undefined;
  try {
    const configPath = resolve(o.configPath);
    // Before the file is read: a link could lead to a folder that another account can write.
    requireRealFolder("The configuration folder", dirname(configPath));
    const config = loadConfig(configPath);
    const { data_dir, secrets_dir, admin_dir } = config;
    if (!admin_dir) throw new Error("The configuration lacks admin_dir.");

    const installed = await isInstalledService(d, config, configPath);
    const stopped = async () => (await queryService(d.run))?.state === "Stopped";
    const dbFile = join(data_dir, DB_FILE);
    const keyFile = join(secrets_dir, STUDENT_ID_KEY_FILE);
    if (installed) {
      if (!(await stopped())) throw new Error(`The service ${SERVICE_NAME} is not stopped. Run ${STOP}, then run the restore again.`);
      // After a restore that stopped halfway, the service refuses to start.
      advice = [dbFile, keyFile].every((file) => existsSync(file))
        ? ` Nothing was moved. To start the service ${SERVICE_NAME} again with the old database, run sc.exe config ${SERVICE_NAME} start= auto, then Start-Service ${SERVICE_NAME}.`
        : ` Do not start the service ${SERVICE_NAME} before a restore has succeeded, because its database or its key is missing.`;
    }
    // Every check comes before the service is disabled, so that a wrong file does not keep a working lab from starting.
    await requireQuietPorts(d, config);
    await checkFolders(d, config, configPath, installed);

    // By their real names, which decide at the end whether they are deleted.
    const given = [o.from, ...(o.keys === undefined ? [] : [o.keys])].map((file) => realpathSync.native(resolve(file)));
    const { db, brokenAt } = openCopy(given[0]!);
    copy = db;
    if (brokenAt !== undefined && !o.allowBrokenChain)
      throw new Error(`The audit chain of this copy is broken at entry ${brokenAt}: its audit log was changed or damaged. Read ${CHAIN_HELP}. To restore it nevertheless, add ${CHAIN_FLAG}.`);
    let key: Uint8Array;
    try {
      key = readStudentIdKey(given[1] ?? keyFile);
    } catch (e) {
      throw new Error(`${given[1] ?? keyFile} is not a readable student ID key. ${messageOf(e)}${given[1] ? "" : " Give the key of the backup with --keys."}`);
    }
    const { application_id } = db.get<{ application_id: number }>("PRAGMA application_id")!;
    const copyKey = (application_id >>> 0).toString(16).padStart(8, "0");
    // 0: made before the first backup.
    if (application_id !== 0 && copyKey !== keyId(key)) throw new Error(`The student ID key does not belong to this backup. Decrypt ${keysBackupName(copyKey)} and give it with --keys.`);

    if (brokenAt !== undefined)
      write(`Warning: the audit chain of this copy is broken at entry ${brokenAt}. Its audit log was changed or damaged, so do not rely on what it says about the time before this restore. The audit log will record that ${CHAIN_FLAG} was used.\n`);
    if (installed) {
      // A crashed service reads as stopped until Windows starts it again.
      await setStartType(d.run, "disabled");
      if (!(await stopped())) {
        await setStartType(d.run, "auto");
        advice = "";
        throw new Error(`The service ${SERVICE_NAME} was started in the meantime, and nothing was changed. Run ${STOP}, then run the restore again.`);
      }
    }

    db.transaction(() => {
      // PA-333. Databases from before the dashboard or the booking site lack these tables.
      for (const table of ["viewer_links", "viewer_sessions", "browser_codes", "browser_sessions"])
        if (db.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", table)) db.run(`DELETE FROM ${table}`);
      appendAudit(db, d, { actor: { kind: "setup" }, action: "database.restored", details: brokenAt === undefined ? {} : { allowed_broken_chain_at: brokenAt } });
    });

    const fresh = (file: string) => `${file}.restoring`;
    const unlinkAll = (files: string[]) => {
      // Removes a name, never what a link leads to.
      for (const file of files) if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
    };
    const clearFresh = () => {
      requireRealFolder("data_dir", data_dir);
      requireRealFolder("secrets_dir", secrets_dir);
      unlinkAll([dbFile, keyFile].flatMap((file) => DB_SUFFIXES.map((suffix) => fresh(file) + suffix)));
    };
    // While SQLite holds a file in data_dir open, Windows lets nobody delete that file or rename the folder, and only an
    // empty folder can become a link. So the service account cannot redirect what follows.
    const anchorFile = `${fresh(dbFile)}-anchor`;
    requireRealFolder("data_dir", data_dir);
    unlinkAll([anchorFile]);
    writeNewFile(anchorFile, new Uint8Array());
    const anchor = openReadOnly(anchorFile);
    const folder = join(admin_dir, `replaced-${toStamp(d.now())}`);
    try {
      requireRealFolder("admin_dir", admin_dir);
      clearFresh();
      writeNewFile(fresh(dbFile), db.bytes());
      if (o.keys !== undefined) writeNewFile(fresh(keyFile), Buffer.from(Buffer.from(key).toString("hex")));

      const service = installed ? await queryService(d.run) : null;
      if (service && (service.state !== "Stopped" || service.start !== "Disabled")) throw new Error(`The service ${SERVICE_NAME} was started or enabled by another program.`);
      const old = [...DB_SUFFIXES.map((suffix) => dbFile + suffix), ...(o.keys === undefined ? [] : [keyFile])].filter(isOrdinaryFile);
      mkdirSync(folder);
      if (installed) advice = ` The service ${SERVICE_NAME} stays disabled until a restore succeeds. Run the restore again.`;
      for (const file of old) moveAside(file, join(folder, basename(file)));
      rename(fresh(dbFile), dbFile);
      // Last: without its key the service does not start, so a restore that stopped halfway cannot be taken for a whole one.
      if (o.keys !== undefined) rename(fresh(keyFile), keyFile);
    } finally {
      try {
        clearFresh();
      } catch {
        // The next restore deletes them, or says why it cannot.
      }
      anchor.close();
      try {
        requireRealFolder("data_dir", data_dir);
        unlinkAll([anchorFile]);
      } catch {
        // Likewise. The file is empty.
      }
    }

    write(`Database restored. The replaced files are in ${folder}. Every manager needs a new dashboard link.\n`);
    if (installed)
      write(`The service ${SERVICE_NAME} is disabled. To start it, run sc.exe config ${SERVICE_NAME} start= auto, then Start-Service ${SERVICE_NAME}. For a rollback, run install-release first, as upgrades.md says.\nThe watchdog deletes the replaced files after 30 days.\n`);
    for (const file of given.filter((file) => isInside(join(admin_dir, "restore"), file)))
      try {
        if (isOrdinaryFile(file)) unlinkSync(file);
      } catch (e) {
        write(`${file} could not be deleted. Delete it by hand, because it is not encrypted. ${messageOf(e)}\n`);
      }
    return 0;
  } catch (e) {
    write(`Restore failed: ${messageOf(e)}${advice}\n`);
    return 1;
  } finally {
    copy?.close();
  }
}
