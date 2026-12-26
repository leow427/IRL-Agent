import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path, { dirname, join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { systemClock, type Clock } from "../clock";
import { loadConfig, type ServiceConfig } from "../config";
import type { ServiceContext } from "../context";
import { holdsData, openExistingDb } from "../db/existing";
import { MIGRATIONS } from "../db/migrations";
import { openDb, openReadOnly } from "../db/sqlite";
import { ApiError } from "../errors";
import { createUpstreamSlot } from "../gateway/upstream";
import { issueCode } from "../identity/codes";
import { createEnrollmentLimiter } from "../identity/enrollment";
import { normalizeStudentId } from "../identity/student-id";
import { hashToken } from "../identity/tokens";
import { createUser, findActiveUserByStudentId, requireActiveUser, updateUser } from "../identity/users";
import { createLogger } from "../log";
import { DB_FILE } from "../main";
import { type InstallDeps, installRelease, windowsInstallDeps } from "../ops/install-release";
import { requireRealFolder } from "../ops/managed-folders";
import { restoreDatabase, verifyBackup } from "../ops/restore";
import { appendAudit } from "../records/audit";
import { installTurns } from "../scheduler/turns";
import { BOOKING_SITE_KEY_FILE, createBookingSiteKeyFile, createEngineKeyFile, createStudentIdKeyFile, readBookingSiteKey, readStudentIdKey, STUDENT_ID_KEY_FILE } from "../secrets";
import { createSettings } from "../settings";
import { isElevated } from "./elevation";
import { formatRosterReport, importRoster, parseRoster, ROSTER_MAX_BYTES, type RosterReport, sameName } from "./roster";

export interface SetupIo {
  readLine(prompt: string): Promise<string>;
  write(text: string): void;
  isElevated(): boolean;
  clock: Clock;
  /** Only on Windows, the one system that install-release and restore know. */
  install?: InstallDeps;
}

const SETUP = { kind: "setup" } as const;

const USAGE = `usage:
  bun run setup init --config <path>
  bun run setup create-admin --config <path> --name <display name>
  bun run setup issue-code --config <path> [--user <account id>]
  bun run setup booking-site-key --config <path>
  bun run setup import-roster --config <path> [--dry-run] <file>
  irl-setup install-release --config <path> --release-dir <dir> [--allow-older]
  irl-setup restore --config <path> --from <file> [--keys <file>] [--allow-broken-chain]
  irl-setup verify-backup --from <file>
create-admin, and issue-code without --user, read the student ID from standard input. It is never accepted as an argument.
`;

const OPTIONS = {
  config: { type: "string" },
  name: { type: "string" },
  user: { type: "string" },
  "dry-run": { type: "boolean" },
  "release-dir": { type: "string" },
  "allow-older": { type: "boolean" },
  from: { type: "string" },
  keys: { type: "string" },
  "allow-broken-chain": { type: "boolean" },
} as const;

type Flag = keyof typeof OPTIONS;

const COMMANDS: Record<string, { required: Flag[]; optional: Flag[]; files: number }> = {
  init: { required: ["config"], optional: [], files: 0 },
  "create-admin": { required: ["config", "name"], optional: [], files: 0 },
  "issue-code": { required: ["config"], optional: ["user"], files: 0 },
  "booking-site-key": { required: ["config"], optional: [], files: 0 },
  "import-roster": { required: ["config"], optional: ["dry-run"], files: 1 },
  "install-release": { required: ["config", "release-dir"], optional: ["allow-older"], files: 0 },
  restore: { required: ["config", "from"], optional: ["keys", "allow-broken-chain"], files: 0 },
  "verify-backup": { required: ["from"], optional: [], files: 0 },
};

/** Only the service migrates a database: a setup program of another release would lock the installed service out of it. */
function requireOwnSchema(schema: number): void {
  if (schema === MIGRATIONS.length) return;
  const newer = schema > MIGRATIONS.length;
  throw new Error(
    `The database has schema ${schema}, which is ${newer ? "newer" : "older"} than this setup program (${MIGRATIONS.length}). Nothing was changed. ` +
      "Use the setup program of the release that is installed." +
      (newer ? "" : " If this is that program, start the service once, which upgrades the database, and run the command again."),
  );
}

/** A service context for setup on the configured database. The caller closes ctx.db. */
export function openContext(config: ServiceConfig, clock: Clock): ServiceContext {
  const keyPath = join(config.secrets_dir, STUDENT_ID_KEY_FILE);
  // Before the database opens, so running a command before init creates nothing.
  if (!existsSync(keyPath)) throw new Error(`The student ID key file ${keyPath} is missing. Run init first.`);
  const studentIdKey = readStudentIdKey(keyPath);
  const db = openExistingDb(join(config.data_dir, DB_FILE), undefined, requireOwnSchema);
  return installTurns({
    config,
    db,
    clock,
    // Setup reports through io.write; nothing it calls logs.
    log: createLogger(() => {}, clock),
    settings: createSettings(db, clock),
    studentIdKey,
    enrollmentLimiter: createEnrollmentLimiter(),
    hooks: { userDisabled: [] },
    // Setup never forwards a chat request, so it neither reads the engine key nor reaches the engine.
    engine: { chat: () => Promise.reject(new Error("setup does not call the engine")) },
    upstreamSlot: createUpstreamSlot(),
  });
}

function withContext<T>(config: ServiceConfig, clock: Clock, fn: (ctx: ServiceContext) => T): T {
  const ctx = openContext(config, clock);
  try {
    return fn(ctx);
  } finally {
    ctx.db.close();
  }
}

/**
 * Whether the file lies in a Git working tree, or in a copy of this repository without Git, as on the workstation. Not
 * asked of this program's own path, which is virtual once compiled.
 */
function insideRepository(file: string): boolean {
  let at = file;
  try {
    // A link is followed to the file that is read.
    at = realpathSync(file);
  } catch {
    // A file that does not exist is judged by its name.
  }
  for (;;) {
    const parent = dirname(at);
    if (parent === at) return false;
    if ([".git", "bun.lock"].some((name) => existsSync(join(parent, name)))) return true;
    at = parent;
  }
}

const codeText = (userId: number, c: { code: string; expiresAt: number }) =>
  `One-time code for account ${userId}: ${c.code}\nIt works once and expires at ${new Date(c.expiresAt).toISOString()} (UTC).\n`;

/** Refuses a link at data_dir or above it, also while the folder does not exist: the service account can swap its data folder. */
export function refuseLinkedDataDir(dataDir: string): void {
  let at = resolve(dataDir);
  while (!lstatSync(at, { throwIfNoEntry: false }) && dirname(at) !== at) at = dirname(at);
  requireRealFolder("data_dir", at);
}

function init(config: ServiceConfig, io: SetupIo): number {
  const studentIdKeyPath = join(config.secrets_dir, STUDENT_ID_KEY_FILE);
  const dbPath = join(config.data_dir, DB_FILE);
  const found = holdsData(dbPath);
  if (!found && holdsData(`${dbPath}-wal`)) {
    // SQLite would delete it.
    throw new Error(`${dbPath} is missing, but ${dbPath}-wal holds changes of an earlier database. Run irl-setup restore, or for a new installation move that file away first.`);
  }
  let schema = 0;
  let accounts = 0;
  if (found) {
    // For reading only: a database is created or finished below, after the keys.
    const db = openReadOnly(dbPath);
    try {
      schema = db.get<{ user_version: number }>("PRAGMA user_version")!.user_version;
      // Schema 0: an earlier init was cut short before it made the first table.
      if (schema > 0) {
        requireOwnSchema(schema);
        accounts = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n;
      }
    } finally {
      db.close();
    }
  }
  // A new key beside existing accounts would make every stored hash unmatchable, and a re-import would duplicate them.
  if (!existsSync(studentIdKeyPath) && accounts > 0) {
    io.write(
      `Setup failed: the student ID key file ${studentIdKeyPath} is missing, but the database ${dbPath} already has accounts, ` +
        "and a new key would not match them. To continue, restore the original key file, or start from an empty data directory.\n",
    );
    return 1;
  }
  mkdirSync(config.data_dir, { recursive: true });
  mkdirSync(config.secrets_dir, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(config.engine.api_key_file), { recursive: true, mode: 0o700 });
  const state = (s: "created" | "exists") => (s === "created" ? "created" : "already present, left unchanged");
  const studentIdKey = state(createStudentIdKeyFile(studentIdKeyPath));
  const engineKey = createEngineKeyFile(config.engine.api_key_file);
  // Last: each migration is a commit of its own, and the service can finish a database that was cut short only with both keys.
  if (schema === 0) openDb(dbPath).close();
  io.write(
    `Database: ${dbPath} (${state(schema > 0 ? "exists" : "created")})\n` +
      `Student ID key file: ${studentIdKeyPath} (${studentIdKey})\n` +
      `Engine API key file: ${config.engine.api_key_file} (${state(engineKey)})\n` +
      // Also when an earlier init was cut short after the keys, because it never came to say this.
      (engineKey === "created" || schema === 0
        ? `Copy the engine API key from ${config.engine.api_key_file} into the key file that Basalt reads with --api-key-file.\n` +
          "Then restart the scheduled task that runs Basalt so Basalt reads the new key, ending all of its processes before starting it again. " +
          "No reboot is needed.\n"
        : "Basalt must already read this key with --api-key-file.\n"),
  );
  return 0;
}

/** The site gets the hash only, so a copy of its configuration cannot pose as the workstation (D-62). */
function bookingSiteKey(config: ServiceConfig, io: SetupIo): number {
  const file = join(config.secrets_dir, BOOKING_SITE_KEY_FILE);
  const created = createBookingSiteKeyFile(file) === "created";
  io.write(
    `Booking site key file: ${file} (${created ? "created" : "already present, left unchanged"})\n` +
      `Set this on the server of the booking site:\nIRL_SITE_KEY_SHA256=${hashToken(readBookingSiteKey(file))}\n` +
      (created ? "Restart the service, so that it reads the key.\n" : "For a new key, delete the file, run this command again and restart the service.\n"),
  );
  return 0;
}

/** Creates the admin account, or makes the admin of a person who is on the roster as staff. */
async function createAdmin(config: ServiceConfig, name: string, io: SetupIo): Promise<number> {
  const ctx = openContext(config, io.clock);
  try {
    const studentId = await io.readLine("Student ID: ");
    const { text, userId, code } = ctx.db.transaction(() => {
      const normalized = normalizeStudentId(studentId);
      let user = normalized === null ? null : findActiveUserByStudentId(ctx, normalized);
      let text: string;
      if (!user) {
        user = createUser(ctx, { displayName: name, studentId, role: "admin" }, SETUP);
        appendAudit(ctx.db, ctx.clock, { actor: SETUP, action: "setup.admin_created", targetKind: "user", targetId: String(user.id) });
        text = `Created admin account ${user.id}.\n`;
      } else {
        const who = `account ${user.id}, ${user.display_name}`;
        if (user.role === "admin") throw new Error(`An active admin account already has this student ID: ${who}. For a one-time code, run issue-code with --user ${user.id}.`);
        // A mistyped student ID can be a colleague's, so the name confirms whom the person meant.
        if (!sameName(name, user.display_name))
          throw new Error(`An active staff account already has this student ID: ${who}. Nothing was changed. To make this person an admin, run the command again with --name "${user.display_name}".`);
        io.write(`This student ID belongs to ${who}. The role changes from staff to admin, and the account's devices and unused one-time codes are removed.\n`);
        updateUser(ctx, user.id, { role: "admin" }, SETUP);
        text = `Account ${user.id} is now an admin account.\n`;
      }
      return { text, userId: user.id, code: issueCode(ctx, user.id, { kind: "setup", userId: null }, SETUP) };
    });
    io.write(`${text}${codeText(userId, code)}Enter it with the student ID when enrolling the first laptop.\n`);
    return 0;
  } finally {
    ctx.db.close();
  }
}

/** For the account with this number, or without one for the person whose student ID is typed in. */
async function issueCodeCommand(config: ServiceConfig, given: string | undefined, io: SetupIo): Promise<number> {
  if (given !== undefined && !/^[1-9][0-9]{0,15}$/.test(given)) {
    io.write("Setup failed: --user must be an account id, a positive whole number.\n");
    return 1;
  }
  const ctx = openContext(config, io.clock);
  try {
    let userId = Number(given);
    if (given === undefined) {
      const normalized = normalizeStudentId(await io.readLine("Student ID: "));
      if (normalized === null) throw new Error("Student ID must be 5 to 12 digits.");
      const found = findActiveUserByStudentId(ctx, normalized);
      if (!found) throw new Error("No active account has this student ID.");
      userId = found.id;
    }
    const user = requireActiveUser(ctx.db, userId);
    const code = issueCode(ctx, userId, { kind: "setup", userId: null }, SETUP);
    io.write(`Account ${userId} is ${user.display_name} (${user.role}).\n${codeText(userId, code)}`);
    return 0;
  } finally {
    ctx.db.close();
  }
}

function importRosterCommand(config: ServiceConfig, file: string, dryRun: boolean, io: SetupIo): number {
  // Before any read: the file holds student IDs and must never be in the working tree.
  if (insideRepository(file)) {
    io.write("Refused: the roster file is inside the repository working tree. Move it outside the repository and run the command again.\n");
    return 1;
  }
  const parsed = statSync(file).size > ROSTER_MAX_BYTES ? null : parseRoster(readFileSync(file, "utf8"));
  let report: RosterReport;
  if (parsed && parsed.errors.length === 0) {
    report = withContext(config, io.clock, (ctx) => importRoster(ctx, parsed.rows, { dryRun }));
  } else {
    const errors = parsed?.errors ?? [{ line: 0, reason: "too_large" as const }];
    // Header and size errors stop the parse; otherwise each data line is either a row or one error.
    const fileErrors = errors.some((e) => e.reason === "header" || e.reason === "too_large");
    const rowsRead = fileErrors ? 0 : (parsed?.rows.length ?? 0) + errors.length;
    report = { rowsRead, createdStaff: 0, createdAdmin: 0, alreadyPresent: 0, adminUserIds: [], errors, dryRun };
  }
  io.write(formatRosterReport(report));
  io.write("The roster file holds student IDs and must stay outside the repository.\n");
  return report.errors.length === 0 ? 0 : 1;
}

const parse = (args: string[]) => {
  try {
    return parseArgs({ args, options: OPTIONS, strict: true, allowPositionals: true });
  } catch {
    // The caller prints usage, never the parser's message: it quotes the argument, which may be a student ID.
    return null;
  }
};

/** The setup command (Task 7). Returns the exit code. */
export async function runSetup(argv: string[], io: SetupIo): Promise<number> {
  const [sub = "", ...rest] = argv;
  // A key holder checks a copy on any machine, with no more rights than reading the file takes.
  if (sub !== "verify-backup" && !io.isElevated()) {
    io.write("This command requires local administrator rights.\n");
    return 2;
  }
  const command = COMMANDS[sub];
  const parsed = parse(rest);
  if (!parsed || !command) {
    io.write(USAGE);
    return 1;
  }
  const { values, positionals } = parsed;
  const allowed = new Set<string>([...command.required, ...command.optional]);
  if (
    Object.keys(values).some((k) => !allowed.has(k)) ||
    command.required.some((k) => values[k] === undefined) ||
    positionals.length !== command.files
  ) {
    io.write(USAGE);
    return 1;
  }
  if (sub === "verify-backup") return verifyBackup(values.from!, io.write);
  if (sub === "install-release" || sub === "restore") {
    if (!io.install) {
      io.write(`${sub} runs only on Windows.\n`);
      return 1;
    }
    if (sub === "restore") return restoreDatabase({ configPath: values.config!, from: values.from!, keys: values.keys, allowBrokenChain: values["allow-broken-chain"] }, io.install, io.write);
    return installRelease({ configPath: values.config!, releaseDir: values["release-dir"]!, allowOlder: values["allow-older"] ?? false }, io.install, io.write);
  }
  try {
    const config = loadConfig(values.config!);
    if (process.platform === "win32") refuseLinkedDataDir(config.data_dir);
    if (sub === "init") return init(config, io);
    if (sub === "create-admin") return await createAdmin(config, values.name!, io);
    if (sub === "booking-site-key") return bookingSiteKey(config, io);
    if (sub === "issue-code") return await issueCodeCommand(config, values.user, io);
    return importRosterCommand(config, resolve(positionals[0]!), values["dry-run"] ?? false, io);
  } catch (e) {
    // ApiError messages never quote a student ID; other errors name a file or a configuration problem.
    io.write(`Setup failed: ${e instanceof ApiError ? e.publicMessage : (e as Error).message}\n`);
    return 1;
  }
}

/** One line from input, or "" when input ends first. rl.question never settles in Bun when input ends without a newline. */
export function readLineFrom(input: Readable, output: Writable, prompt: string): Promise<string> {
  const rl = createInterface({ input, output, terminal: false });
  return new Promise<string>((done) => {
    rl.once("line", done);
    rl.once("close", () => done(""));
    output.write(prompt);
  }).finally(() => rl.close());
}

if (import.meta.main) {
  const io: SetupIo = {
    readLine: (prompt) => readLineFrom(process.stdin, process.stdout, prompt),
    write: (text) => void process.stdout.write(text),
    isElevated,
    clock: systemClock,
    install: process.platform === "win32" ? windowsInstallDeps : undefined,
  };
  process.exit(await runSetup(Bun.argv.slice(2), io));
}
