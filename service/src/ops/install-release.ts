import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { checkFiles, limited, parseAllowedSigners, parseManifest, type ReleaseManifest, removeIfFree, rename, type Run, spawnRun, TIMED_OUT, verifyManifestSignature, writeNew } from "@irl/shared";
import { isInside, loadConfig, type ServiceConfig } from "../config";
import { holdsData, missingDatabase } from "../db/existing";
import { MIGRATIONS, migrate } from "../db/migrations";
import { openBytes, openReadOnly } from "../db/sqlite";
import { DB_FILE } from "../main";
import { preUpgradeName, renameFlushed } from "./admin-files";
import type { HealthDetail } from "./health-detail";
import { EMPTY_RECORD, type FolderRecord, inspectFolders, isOrdinaryFile, managedFolders, readRecord, recordFile, requireRealFolder, setUpFolders, writeRecord } from "./managed-folders";
import { decode, publishClient, published } from "./publish";
import { engineTaskProblem, readHealth } from "./watchdog";
import { installWatchdogTask } from "./watchdog-task";
import { system32, writeEvent } from "./windows";
import { checkServiceAccount, createService, hasOwnAccount, INSTALL_ROOT, queryService, readInstalled, SERVICE_NAME, type ServiceState, setServiceAccount, setStartType, startWindowsService, stopService, writeWinsw } from "./windows-service";

const HEALTH_WAIT_MS = 60_000;
/** Without one of these the installation would stop halfway. */
const REQUIRED = ["service/irl-service.exe", "service/irl-watchdog.exe", "service/winsw.exe", "trust/allowed_signers"];

export type InstallDeps = {
  run: Run;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  readHealth: (port: number) => Promise<HealthDetail | null>;
  /** Whether a program accepts connections there. */
  portAnswers: (host: string, port: number) => Promise<boolean>;
  installRoot: string;
};

const portAnswers: InstallDeps["portAnswers"] = (host, port) =>
  new Promise((done) => {
    const socket = connect({ host: host.replace(/^\[|\]$/g, ""), port });
    const end = (answers: boolean) => {
      socket.destroy();
      done(answers);
    };
    socket.setTimeout(5000, () => end(false));
    socket.once("connect", () => end(true));
    socket.once("error", () => end(false));
  });

/** What irl-setup uses on the workstation. */
export const windowsInstallDeps: InstallDeps = { run: spawnRun, now: Date.now, sleep: Bun.sleep, readHealth, portAnswers, installRoot: INSTALL_ROOT };

/** Refuses while the service of this configuration still runs, however it was started. */
export async function requireQuietPorts(d: InstallDeps, { listen }: ServiceConfig): Promise<void> {
  for (const [host, port] of [[listen.host, listen.port], ["127.0.0.1", listen.health_port]] as const)
    if (await d.portAnswers(host, port)) throw new Error(`Another program answers on port ${port}. If it is the service in a window, stop it there with Ctrl+C.`);
}

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function loadInstallConfig(configPath: string, installRoot: string) {
  // Before the file is read: a link could lead to a folder that the service account can write.
  requireRealFolder("The configuration folder", dirname(configPath));
  const c = loadConfig(configPath);
  const { admin_dir, logs_dir, install_dir, public_url, watchdog, release } = c;
  if (!admin_dir || !logs_dir || !install_dir || !public_url || !watchdog || !release) {
    const missing = Object.entries({ admin_dir, logs_dir, install_dir, public_url, watchdog, "release.allowed_signers_file": release }).filter(([, value]) => !value);
    throw new Error(`The configuration lacks ${missing.map(([name]) => name).join(", ")}.`);
  }
  if (!isInside(c.secrets_dir, c.engine.api_key_file)) throw new Error("engine.api_key_file must lie in secrets_dir, the only folder whose keys the service account can read.");
  for (const { name, dir } of managedFolders(c, configPath))
    if (isInside(installRoot, dir) || isInside(dir, installRoot)) throw new Error(`${name}: ${dir} must not overlap the program folder ${installRoot}.`);
  return { config: c, admin_dir, logs_dir, install_dir, public_url, engineTask: watchdog.engine_task_name, trustFile: release.allowed_signers_file };
}

function readManifest(releaseDir: string): { bytes: Uint8Array; manifest: ReleaseManifest } {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(join(releaseDir, "release.txt"));
  } catch {
    throw new Error(`${releaseDir} holds no release: release.txt cannot be read.`);
  }
  const manifest = parseManifest(decode(bytes));
  const missing = REQUIRED.find((path) => !manifest.files.some((f) => f.path === path));
  if (missing) throw new Error(`The release does not hold ${missing}.`);
  return { bytes, manifest };
}

/**
 * Copies the release to releases\<version> and returns that folder. The signature and every file are checked on the copy,
 * which only administrators can write, before it gets its name. So a folder that is already there has passed the check,
 * perhaps with a key that was replaced since, and only its files are checked again.
 */
async function storeRelease(d: InstallDeps, source: string, r: ReturnType<typeof readManifest>, trustFile: string): Promise<string> {
  const { version, files } = r.manifest;
  const releases = join(d.installRoot, "releases");
  mkdirSync(releases, { recursive: true });
  requireRealFolder("The program folder", releases);
  const dir = join(releases, version);
  const roots = [...new Set(files.map((f) => f.path.split("/")[0]!))];
  if (lstatSync(dir, { throwIfNoEntry: false })) {
    if (!Buffer.from(r.bytes).equals(readFileSync(join(dir, "release.txt")))) throw new Error(`Another build of release ${version} is already installed. Give this one a new version.`);
    const check = await checkFiles(dir, r.manifest, roots);
    if (!check.ok) throw new Error(`${dir} is damaged: ${check.path} does not match the release. Delete this folder and run the command again with a complete release folder.`);
    return dir;
  }
  const partial = `${dir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  try {
    const copy = (path: string) => {
      let data: Uint8Array;
      try {
        data = readFileSync(join(source, path));
      } catch {
        throw new Error(`The release folder is not complete: ${path} cannot be read.`);
      }
      mkdirSync(dirname(join(partial, path)), { recursive: true });
      writeFileSync(join(partial, path), data, { flag: "wx" });
    };
    copy("release.txt.sig");
    writeFileSync(join(partial, "release.txt"), r.bytes, { flag: "wx" });
    const signed = await verifyManifestSignature({
      manifest: r.bytes,
      signaturePath: join(partial, "release.txt.sig"),
      allowedSignersPath: trustFile,
      run: async (...command) => {
        const r = await limited(d.run)(...command);
        if (r.status === TIMED_OUT)
          throw new Error(
            "ssh-keygen did not finish the signature check. In an SSH session it never does. Run this command on the workstation's desktop, directly or over a desktop connection such as RustDesk.",
          );
        return r;
      },
      sshKeygen: system32("OpenSSH\\ssh-keygen.exe"),
    });
    if (!signed) throw new Error(`The release is not signed by a key in ${trustFile}.`);
    for (const { path } of files) copy(path);
    const check = await checkFiles(partial, r.manifest, roots);
    if (!check.ok) throw new Error(`${check.path} does not match the signed release.`);
    rename(partial, dir);
  } catch (e) {
    removeIfFree(partial);
    throw e;
  }
  return dir;
}

/** The newest copy of a database that `version` used, or the folder of the copies. */
function copyFor(folder: string, version: string): string {
  let names: string[] = [];
  try {
    names = readdirSync(folder).filter((name) => name.startsWith(`irl-${version}-to-`) && name.endsWith(".db"));
  } catch {
    // No copy was ever made.
  }
  const stamp = (name: string) => name.slice(-"YYYYMMDDTHHMMSSZ.db".length);
  return join(folder, names.sort((a, b) => (stamp(a) < stamp(b) ? -1 : 1)).at(-1) ?? "");
}

/** The database, and what SQLite writes beside it. */
export const DB_SUFFIXES = ["", "-wal", "-shm", "-journal"];

/** Refuses a link at data_dir, above it, or in place of a file of the database. */
function checkDbFiles(dataDir: string): void {
  requireRealFolder("data_dir", dataDir);
  const file = join(dataDir, DB_FILE);
  for (const suffix of DB_SUFFIXES) isOrdinaryFile(file + suffix);
  if (!holdsData(file)) throw missingDatabase(file);
}

/** The database in data_dir, for reading. Even then SQLite writes beside it, at the first query. */
function openServiceDb(dataDir: string): ReturnType<typeof openReadOnly> {
  checkDbFiles(dataDir);
  const db = openReadOnly(join(dataDir, DB_FILE));
  try {
    // Again: from now on Windows does not let the folder be renamed, because a file in it is open.
    checkDbFiles(dataDir);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

const schemaOf = (db: ReturnType<typeof openReadOnly>) => db.get<{ user_version: number }>("PRAGMA user_version")!.user_version;

/** Writes a checked copy of the database into admin_dir\pre-upgrade, under its final name only once it is whole. */
function copyDatabase(db: ReturnType<typeof openReadOnly>, folder: string, name: string): string {
  mkdirSync(folder, { recursive: true });
  requireRealFolder("admin_dir", folder);
  for (const left of readdirSync(folder)) if (left.includes(".partial")) rmSync(join(folder, left), { force: true });
  const file = join(folder, name);
  db.all("VACUUM INTO ?", `${file}.partial`);
  const copy = openReadOnly(`${file}.partial`);
  try {
    if (copy.get<{ integrity_check: string }>("PRAGMA integrity_check")?.integrity_check !== "ok" || schemaOf(copy) !== schemaOf(db)) throw new Error("The copy of the database failed its check.");
  } finally {
    copy.close();
  }
  renameFlushed(`${file}.partial`, file);
  return file;
}

/**
 * Runs this program's migrations on a copy in memory, so that nothing more is written to the disk. A copy that cannot be
 * migrated is deleted, because no release will change the database that it was made of.
 */
function tryMigration(copied: string): void {
  try {
    const db = openBytes(readFileSync(copied));
    try {
      migrate(db);
    } finally {
      db.close();
    }
  } catch (e) {
    removeIfFree(copied);
    throw new Error(`The database cannot be upgraded for this release. This was tried on a copy, and the database itself was not changed. ${messageOf(e)}`);
  }
}

async function waitForHealth(d: InstallDeps, port: number, since: number): Promise<void> {
  for (const until = d.now() + HEALTH_WAIT_MS; d.now() < until; await d.sleep(1000)) {
    const health = await d.readHealth(port);
    // Only an answer of this start counts.
    if (health && Date.parse(health.started_at) >= since) return;
  }
  throw new Error(`The service did not answer within ${HEALTH_WAIT_MS / 1000} seconds. Its output is in logs_dir.`);
}

/** Whether the installed service runs and answers. One that has just started gets the time of a start. */
async function isWorking(d: InstallDeps, port: number): Promise<boolean> {
  if ((await queryService(d.run))?.state !== "Running") return false;
  return waitForHealth(d, port, 0).then(() => true, () => false);
}

/**
 * After a stop that failed: a service that goes on running must start again by itself, as before. One that the runbook
 * had stopped and disabled stays so. Returns what a person has to do when this fails too.
 */
async function enableAgain(run: Run, before: ServiceState): Promise<string> {
  if (!hasOwnAccount(before) || (before.start !== "Auto" && before.state !== "Running")) return "";
  try {
    await setStartType(run, "auto");
    return "";
  } catch {
    return ` The service ${SERVICE_NAME} may still run, but it is disabled, so Windows would not start it again after a crash or a restart. Run sc.exe config ${SERVICE_NAME} start= auto, also while it runs.`;
  }
}

/** Deletes the releases that are not listed, and what an interrupted copy left. */
function removeReleases(installRoot: string, keep: (string | null)[]): void {
  const releases = join(installRoot, "releases");
  for (const name of readdirSync(releases)) {
    if (keep.includes(name)) continue;
    const old = join(releases, name.endsWith(".partial") ? name : `${name}.partial`);
    try {
      // A release that is in use keeps its name and every file.
      if (old !== join(releases, name)) rename(join(releases, name), old);
    } catch {
      continue;
    }
    removeIfFree(old);
  }
}

const RUN_AGAIN = "Correct the cause and run the same command again.";
const START_AGAIN = `${RUN_AGAIN} If the service is stopped, sc.exe config ${SERVICE_NAME} start= auto and then Start-Service ${SERVICE_NAME} start the installed release again.`;
const DO_NOT_START = `${RUN_AGAIN} Do not start the service ${SERVICE_NAME} by hand before that.`;
const FOREGROUND = `To run the service as before, follow "Going back to the foreground service" in docs/runbooks/workstation-install.md.`;

/** `irl-setup install-release`: installs, upgrades or rolls back the Windows service (Phase 5 plan, Task 8). Returns the exit code. */
export async function installRelease(o: { configPath: string; releaseDir: string; allowOlder: boolean }, d: InstallDeps, write: (text: string) => void): Promise<0 | 1> {
  /** What a person can do after a failure at this point. */
  let advice = o.allowOlder ? DO_NOT_START : "";
  try {
    const configPath = resolve(o.configPath);
    const { config, admin_dir, logs_dir, install_dir, public_url, engineTask, trustFile } = loadInstallConfig(configPath, d.installRoot);
    const folders = managedFolders(config, configPath);

    const problem = await engineTaskProblem(d.run, engineTask);
    if (problem) throw new Error(`${problem} Without it, the watchdog could not start Basalt again.`);

    const service = await queryService(d.run);
    const installed = readInstalled(d.installRoot)?.version ?? null;
    const saved = readRecord(configPath);
    if (!saved && (service || installed)) throw new Error(`The service ${SERVICE_NAME} was installed before, but ${recordFile(configPath)} does not exist. Use the configuration that it was installed with.`);
    const record: FolderRecord = saved ?? structuredClone(EMPTY_RECORD);
    // After going back to the foreground service there is no release to go back to. The trust file stays as new as it is.
    if (!installed) record.release = record.previous = null;
    const save = () => writeRecord(configPath, record);
    // Early, so that a refusal does not stop the service. Only the check in setUpFolders counts.
    await inspectFolders(d.run, folders, record);

    const source = resolve(o.releaseDir);
    const release = readManifest(source);
    const { version, schema } = release.manifest;
    // The migrations are part of this program, so only that of the release itself can try them.
    if (schema !== MIGRATIONS.length)
      throw new Error(`Release ${version} has database schema ${schema}, and this setup program has ${MIGRATIONS.length}. Run the command with the setup program of that release, ${join(source, "service", "irl-setup.exe")}.`);
    if (installed && !o.allowOlder && Bun.semver.order(version, installed) < 0)
      throw new Error(`Release ${version} is older than the installed release ${installed}. To go back to it, follow docs/runbooks/upgrades.md, which adds --allow-older.`);
    try {
      parseAllowedSigners(decode(readFileSync(trustFile)));
    } catch (e) {
      throw new Error(`release.allowed_signers_file cannot be used. ${messageOf(e)}`);
    }
    const releaseDir = await storeRelease(d, source, release, trustFile);
    const newKeys = parseAllowedSigners(decode(readFileSync(join(releaseDir, "trust/allowed_signers"))));

    // A release that came up too late for its own run is on no record. Saved before the stop, after which nobody can see
    // that it worked. One that does not answer is not taken for a working one.
    if (installed && installed !== version && installed !== record.release && (await isWorking(d, config.listen.health_port))) {
      record.previous = record.release;
      record.release = installed;
      save();
    }
    // Until a release has come up, there is no installed one to go back to. On the way to an older one, a start would
    // bring up the newer release, which migrates a restored copy again.
    const wayBack = record.release === null ? `${RUN_AGAIN} ${FOREGROUND}` : hasOwnAccount(service) && !o.allowOlder ? START_AGAIN : DO_NOT_START;
    advice = wayBack;
    if (service) {
      try {
        await setStartType(d.run, "disabled");
        await stopService(d);
      } catch (e) {
        throw new Error(`${messageOf(e)}${await enableAgain(d.run, service)}`);
      }
    }
    await requireQuietPorts(d, config);

    await setUpFolders(d.run, folders, record, configPath);

    const copies = join(admin_dir, "pre-upgrade");
    let copied: string | null = null;
    const db = openServiceDb(config.data_dir);
    try {
      const current = schemaOf(db);
      // The service would refuse to start with it.
      if (current < 1) throw missingDatabase(join(config.data_dir, DB_FILE));
      if (current > schema) throw new Error(`The database is newer than this release. Restore the pre-upgrade copy first: ${copyFor(copies, version)}`);
      // The same release migrates a database too, when an earlier run stopped before its first start.
      if (installed !== version || current < schema) {
        const from = installed !== version ? installed : record.release !== version ? record.release : null;
        copied = copyDatabase(db, copies, preUpgradeName(from, version, d.now()));
        if (current < schema) tryMigration(copied);
      }
    } finally {
      db.close();
    }

    // From here on this release counts as installed, so a later run must know that none came up before it.
    save();
    writeWinsw(d.installRoot, { releaseDir, configPath, logsDir: logs_dir });
    // Every failure from here on leaves the new release in place.
    const before = record.release === version ? record.previous : record.release;
    const inPlace = (next: string) => {
      const goBack = record.release === null ? ` ${FOREGROUND}` : before === null ? "" : ` To go back to release ${before}, follow docs/runbooks/upgrades.md.`;
      // Whether it ever worked is not known, so its records may be the newest ones.
      const between = copied && installed && installed !== version && installed !== before ? ` The database as release ${installed} left it is in ${copied}.` : "";
      return `Release ${version} is in place. ${next}${goBack}${goBack && ` The database from before is in ${copyFor(copies, before ?? "none")}.`}${between}`;
    };
    advice = inPlace(DO_NOT_START);
    if (!service) await createService(d.run, d.installRoot);
    await setServiceAccount(d.run);
    advice = inPlace(RUN_AGAIN);

    // Never from an older release, which could bring back a key that was replaced.
    if (record.trusted === null || Bun.semver.order(version, record.trusted) > 0) {
      writeNew(trustFile, `${newKeys.join("\n")}\n`);
      renameFlushed(`${trustFile}.new`, trustFile);
      record.trusted = version;
      save();
    }
    if (!(await writeEvent(d.run, { id: 1, type: "INFORMATION", text: `Release ${version} of IRL Agent was installed.` }))) throw new Error("Windows did not accept an entry in the Application log.");
    await installWatchdogTask(d.run, { program: join(releaseDir, "service", "irl-watchdog.exe"), configPath, adminDir: admin_dir });

    advice = inPlace(DO_NOT_START);
    await checkServiceAccount(d.run);
    advice = inPlace(RUN_AGAIN);
    record.service_started = true;
    save();
    await setStartType(d.run, "auto");
    const since = d.now();
    await startWindowsService(d.run);
    await waitForHealth(d, config.listen.health_port, since);
    if (record.release !== version) {
      record.previous = record.release;
      record.release = version;
      save();
    }
    write(`Release ${version} is installed, and the service ${SERVICE_NAME} is running.\n`);
    if (copied) write(`The database from before is kept for 30 days in ${copied}.\n`);

    advice = `The service is running. ${RUN_AGAIN}`;
    const offered = published(install_dir)?.version;
    if (offered && Bun.semver.order(version, offered) < 0) write(`Laptops keep getting release ${offered} of the client.\n`);
    else {
      publishClient({ releaseDir, installDir: install_dir, publicUrl: public_url, manifest: release.bytes, signature: readFileSync(join(releaseDir, "release.txt.sig")) });
      write(`Laptops get release ${version} of the client from ${public_url}.\n`);
    }
    // Also the one that this run replaced, when it is on no record: it may have worked. The next upgrade removes it.
    removeReleases(d.installRoot, [record.release, record.previous, installed]);
    return 0;
  } catch (e) {
    write(`Installation failed: ${messageOf(e)}${advice && ` ${advice}`}\n`);
    return 1;
  }
}
