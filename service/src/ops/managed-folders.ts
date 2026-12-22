import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Run } from "@irl/shared";
import { z } from "zod";
import { rename, writeNew } from "../../../client/src/home";
import type { ServiceConfig } from "../config";
import { isRealFolder } from "./admin-files";
import { powershell } from "./windows";
import { SERVICE_NAME, serviceSid } from "./windows-service";

const version = z.string().regex(/^\d+\.\d+\.\d+$/).nullable();
const FolderRecord = z.strictObject({
  /** Whether the service account has ever run. From then on no permission of a folder it can write is changed. */
  service_started: z.boolean(),
  /** The folders this command has set up. `creating` is written before a folder is made, so a run cut short can go on. */
  folders: z.record(z.string(), z.enum(["creating", "ready"])),
  /** The newest release whose trust file was adopted. A rollback does not lower it (PA-318). */
  trusted: version,
  /** The last release that came up, and the one that came up before it. */
  release: version,
  previous: version,
});
export type FolderRecord = z.infer<typeof FolderRecord>;

export const EMPTY_RECORD: FolderRecord = { service_started: false, folders: {}, trusted: null, release: null, previous: null };

/** The record of install-release, in the configuration's admin-only folder. */
export const recordFile = (configPath: string): string => join(dirname(configPath), "folders.json");

export function readRecord(configPath: string): FolderRecord | null {
  const file = recordFile(configPath);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  try {
    return FolderRecord.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    throw new Error(`${file} cannot be read.`);
  }
}

function flush(path: string, flags: "r" | "r+"): void {
  const fd = openSync(path, flags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Gives a finished file its name once its content is on the disk, so that a power cut leaves no half of it under that name. */
export function renameFlushed(from: string, to: string): void {
  flush(from, "r+");
  rename(from, to);
  // Windows opens no folder this way. NTFS keeps a journal of its names.
  if (process.platform !== "win32") flush(dirname(to), "r");
}

export function writeRecord(configPath: string, record: FolderRecord): void {
  const file = recordFile(configPath);
  writeNew(file, `${JSON.stringify(record, null, 2)}\n`);
  renameFlushed(`${file}.new`, file);
}

// Rights of the service account, as SDDL writes them.
const READ = "FR";
const MODIFY = "0x1301bf";

/** `fromRunbook`: the runbooks make the folder, not this command. `rights`: those of the service account. */
export type ManagedFolder = { name: string; dir: string; rights: string | null; fromRunbook: boolean };

/** The folders of PA-301. The configuration's own comes first, because the record of the others lies in it. */
export function managedFolders(c: ServiceConfig, configPath: string): ManagedFolder[] {
  const all: [string, string | undefined, string | null, boolean][] = [
    ["The configuration folder", dirname(configPath), READ, true],
    ["data_dir", c.data_dir, MODIFY, true],
    ["secrets_dir", c.secrets_dir, READ, true],
    ["admin_dir", c.admin_dir, null, false],
    ["logs_dir", c.logs_dir, MODIFY, false],
    ["install_dir", c.install_dir, READ, false],
    ["backup.destination_dir", c.backup?.destination_dir, MODIFY, false],
  ];
  return all.flatMap(([name, dir, rights, fromRunbook]) =>
    // Whoever runs a network share sets its permissions.
    dir === undefined || /^[\\/]{2}/.test(dir) ? [] : [{ name, dir: resolve(dir), rights, fromRunbook }],
  );
}

/** Throws unless the folder and every folder above it are real. A check on a folder of the service lasts only while it is stopped. */
export function requireRealFolder(name: string, dir: string): void {
  let real = false;
  try {
    real = isRealFolder(dir);
  } catch {
    // What cannot be checked is refused.
  }
  if (!real) throw new Error(`${name}: ${dir} must be an existing folder under its full name, and neither it nor a folder above it may be a link.`);
}

/** Whether the file exists. Throws on a link, a folder, and a file that has a second name somewhere else. */
export function isOrdinaryFile(file: string): boolean {
  const s = lstatSync(file, { throwIfNoEntry: false });
  if (s && (!s.isFile() || s.nlink !== 1)) throw new Error(`${file} must be an ordinary file with one name.`);
  return s !== undefined;
}

const ADMINISTRATORS = "S-1-5-32-544";
const SYSTEM = "S-1-5-18";
/** Owns the root of the system drive and C:\Program Files. */
const TRUSTED_INSTALLER = serviceSid("TrustedInstaller");
const SERVICE_SID = serviceSid(SERVICE_NAME);

/** `accounts`: the SIDs of those let in. */
type Access = { owner: string; accounts: string[]; sddl: string };

// For each folder: its owner, the allow entries that count for the folder itself as SID:mask, and the permissions as SDDL.
const READ_ACCESS =
  "$sid = [Security.Principal.SecurityIdentifier]; [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; " +
  "foreach ($p in $env:IRL_FOLDERS.Split('|')) { $a = [IO.Directory]::GetAccessControl($p, 'Owner, Access'); " +
  "$allowed = $a.GetAccessRules($true, $true, $sid) | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.PropagationFlags -notmatch 'InheritOnly' } | " +
  "ForEach-Object { $_.IdentityReference.Value + ':' + [int]$_.FileSystemRights }; " +
  "$a.GetOwner($sid).Value + ' ' + ($allowed -join ',') + ' ' + $a.GetSecurityDescriptorSddlForm('Access') }";

const DELETE = 0x10000;
/** DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership, and GENERIC_ALL, which stands for them all. */
const REPLACE_BELOW = 0x40 | 0x40000 | 0x80000 | 0x10000000;

/**
 * The owner and the permissions of folders. Every folder above them is checked too, because whoever owns, renames or
 * deletes one of those can put another folder in the place of the one below. Of a missing folder, only those above are
 * read. Throws when an account that is not trusted could do so, or owns one of the folders.
 */
export async function checkOwners(run: Run, folders: Pick<ManagedFolder, "name" | "dir">[], missing: typeof folders = []): Promise<Map<string, Access>> {
  const asked = new Map(folders.map((f) => [f.dir, { name: f.name, above: false }]));
  for (const f of [...folders, ...missing])
    for (let at = f.dir; dirname(at) !== at; ) {
      at = dirname(at);
      if (!asked.has(at)) asked.set(at, { name: `The folder above ${f.name}`, above: true });
    }
  // No Windows path holds a bar.
  const [me, ...lines] = await powershell(run, READ_ACCESS, { IRL_FOLDERS: [...asked.keys()].join("|") });
  if (lines.length !== asked.size) throw new Error("Windows did not report the owners of the folders.");
  const result = new Map<string, Access>();
  // In order, so the first folder gives the error.
  for (const [i, [dir, { name, above }]] of [...asked].entries()) {
    const trusted = [ADMINISTRATORS, SYSTEM, me, ...(above ? [TRUSTED_INSTALLER] : [])];
    const [, owner = "", allowed = "", sddl = ""] = /^(\S+) (\S*) (.*)$/.exec(lines[i]!) ?? [];
    if (!trusted.includes(owner)) throw new Error(`${name}: ${dir} belongs to another account (${(await accountNames(run, [owner]))[0]}), so it is not used.`);
    // Nobody can delete or rename the root of a drive.
    const harmful = dirname(dir) === dir ? REPLACE_BELOW : REPLACE_BELOW | DELETE;
    const entries = allowed.split(",").filter(Boolean).map((entry) => entry.split(":") as [string, string]);
    const other = above && entries.find(([sid, mask]) => !trusted.includes(sid) && Number(mask) & harmful);
    if (other) {
      throw new Error(
        `${name}: ${dir} can be replaced by another account (${(await accountNames(run, [other[0]]))[0]}). Take that right away, or, before the first install, choose a folder directly below C:\\ProgramData.`,
      );
    }
    result.set(dir, { owner, accounts: entries.map(([sid]) => sid), sddl });
  }
  return result;
}

/** Administrators own the folder, nothing is inherited, and only they, SYSTEM and, with `rights`, the service account are let in. */
const accessFor = (rights: string | null) => `O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)${rights === null ? "" : `(A;OICI;${rights};;;${SERVICE_SID})`}`;

async function withAccess(run: Run, f: Pick<ManagedFolder, "name" | "dir">, rights: string | null, command: string): Promise<void> {
  // May take long: Windows changes every file in the folder, and must not be stopped between two of them.
  const text = `$a = New-Object Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm($env:IRL_ACCESS, 'Owner, Access'); ${command}; 'done'`;
  const lines = await powershell(run, text, { IRL_FOLDER: f.dir, IRL_ACCESS: accessFor(rights) }, true);
  if (lines.at(-1) !== "done") throw new Error(`${f.name}: Windows did not set the permissions of ${f.dir}.`);
}

/** Replaces the owner and every permission of one folder in one call. Windows passes the new entries on to what lies inside. */
export async function setAccess(run: Run, f: ManagedFolder): Promise<void> {
  requireRealFolder(f.name, f.dir);
  await withAccess(run, f, f.rights, "[IO.Directory]::SetAccessControl($env:IRL_FOLDER, $a)");
}

/** Whether nothing is inherited, and only Administrators, SYSTEM and, with exactly `rights`, the service account are let in. */
export function isClosed(sddl: string, rights: string | null = null): boolean {
  const others = [...sddl.matchAll(/\(([^)]*)\)/g)].map(([, entry]) => entry!).filter((entry) => !/;;;(BA|SY)$/.test(entry));
  return /^D:P[AIR]*\(/.test(sddl) && others.join() === (rights === null ? "" : `A;OICI;${rights};;;${SERVICE_SID}`);
}

const isOurs = (a: Access, rights: string | null = null) => a.owner === ADMINISTRATORS && isClosed(a.sddl, rights);

/**
 * Creates a folder that is closed from its first moment. Whoever opens an open folder before it is closed could keep the
 * right to turn it into a link. Windows says nothing when the folder is there already, so the result is checked.
 */
export async function createFolder(run: Run, f: Pick<ManagedFolder, "name" | "dir">): Promise<void> {
  requireRealFolder(`The folder above ${f.name}`, dirname(f.dir));
  await withAccess(run, f, null, "[void][IO.Directory]::CreateDirectory($env:IRL_FOLDER, $a)");
  requireRealFolder(f.name, f.dir);
  const access = (await checkOwners(run, [f])).get(f.dir)!;
  requireRealFolder(f.name, f.dir);
  if (!isOurs(access) || readdirSync(f.dir).length > 0) throw new Error(`${f.name}: another program made the folder ${f.dir}. Look at what it holds, then delete the folder and run the command again.`);
}

const key = (dir: string) => (process.platform === "win32" ? dir.toLowerCase() : dir);
type Step = { folder: ManagedFolder; action: "take" | "create" | "finish" | "mark" | "keep" };

/** What each folder needs. Throws on a folder that must not be used, and changes nothing. */
export async function inspectFolders(run: Run, folders: ManagedFolder[], record: FolderRecord): Promise<Step[]> {
  const present = folders.filter((f) => lstatSync(f.dir, { throwIfNoEntry: false }));
  for (const f of folders) {
    const known = record.folders[key(f.dir)];
    if (!known && f.fromRunbook && record.service_started) throw new Error(`${f.name}: the service was installed with another folder than ${f.dir}, and this command cannot move it. Put the old value back.`);
    if (!present.includes(f)) {
      if (f.fromRunbook) throw new Error(`${f.name}: ${f.dir} does not exist.${record.service_started ? "" : " Run irl-setup init first."}`);
      requireRealFolder(`The folder above ${f.name}`, dirname(f.dir));
      continue;
    }
    requireRealFolder(f.name, f.dir);
    if (!known && !f.fromRunbook) throw new Error(`${f.name}: ${f.dir} exists already, and this command did not create it. Choose a folder that does not exist yet.`);
  }
  const access = await checkOwners(run, present, folders.filter((f) => !present.includes(f)));
  const stepOf = async (folder: ManagedFolder): Promise<Step> => {
    const known = record.folders[key(folder.dir)];
    const now = access.get(folder.dir);
    if (!now) return { folder, action: "create" };
    const complete = isClosed(now.sddl, folder.rights);
    if (known === "ready") {
      if (!complete) {
        const service = folder.rights === null ? "" : `, and the service account with ${folder.rights === READ ? "Read" : "Modify"}`;
        const others = new Set(now.accounts.filter((sid) => ![ADMINISTRATORS, SYSTEM, folder.rights === null ? "" : SERVICE_SID].includes(sid)));
        throw new Error(
          `${folder.name}: ${folder.dir} must let in only Administrators and SYSTEM with full control${service}.${others.size ? ` It also lets in ${(await accountNames(run, [...others])).join(", ")}.` : ""} ` +
            `If the setting was changed, put the old value back. Otherwise follow "Repairing a folder that is already set up" in docs/runbooks/workstation-install.md.`,
        );
      }
      return { folder, action: "keep" };
    }
    if (!known) {
      // The permissions pass to all that lies below, so a configuration left in a shared folder must not change that folder.
      if (!complete && !isClosed(now.sddl)) throw new Error(`${folder.name}: only Administrators and SYSTEM may have permissions on ${folder.dir}. Set them as docs/runbooks/workstation-install.md describes.`);
      return { folder, action: "take" };
    }
    // The service account gets its rights last, so this one was complete, and the account may have run since.
    if (folder.rights !== null && isOurs(now, folder.rights)) return { folder, action: "mark" };
    // A run that was cut short made this folder closed, or another program made it.
    if (!isOurs(now)) throw new Error(`${folder.name}: ${folder.dir} was not made by this command, or was changed since. Look at what it holds, then delete the folder and run the command again.`);
    if (readdirSync(folder.dir).length > 0) throw new Error(`${folder.name}: another program wrote into the new folder ${folder.dir}. Look at what it holds, then delete the folder and run the command again.`);
    return { folder, action: "finish" };
  };
  const steps: Step[] = [];
  // One at a time, so the first folder in order gives the error.
  for (const folder of folders) steps.push(await stepOf(folder));
  return steps;
}

/** The names of accounts, for a message. A SID that Windows cannot name stays a SID, and so do all if Windows does not answer. */
async function accountNames(run: Run, sids: string[]): Promise<string[]> {
  const text = "foreach ($s in $env:IRL_SIDS.Split(',')) { try { ([Security.Principal.SecurityIdentifier]$s).Translate([Security.Principal.NTAccount]).Value } catch { $s } }";
  const names = await powershell(run, text, { IRL_SIDS: sids.join(",") }).catch(() => []);
  return names.length === sids.length ? names : sids;
}

/**
 * Creates the folders that are missing and sets their permissions (PA-301). The service must be stopped and disabled. A
 * folder that was set up before is checked and not changed.
 */
export async function setUpFolders(run: Run, folders: ManagedFolder[], record: FolderRecord, configPath: string): Promise<void> {
  const note = (f: ManagedFolder, state: "creating" | "ready") => {
    record.folders[key(f.dir)] = state;
    writeRecord(configPath, record);
  };
  for (const { folder, action } of await inspectFolders(run, folders, record)) {
    if (action === "keep") continue;
    if (action === "create") {
      note(folder, "creating");
      await createFolder(run, folder);
    }
    if (action === "take" || (action !== "mark" && folder.rights !== null)) await setAccess(run, folder);
    note(folder, "ready");
  }
}
