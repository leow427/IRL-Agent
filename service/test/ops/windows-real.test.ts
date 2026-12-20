import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Run, spawnRun } from "@irl/shared";
import { checkOwners, createFolder, EMPTY_RECORD, inspectFolders, isClosed, type ManagedFolder, setAccess, setUpFolders } from "../../src/ops/managed-folders";
import { powershell, system32 } from "../../src/ops/windows";
import { queryService, serviceSid } from "../../src/ops/windows-service";

/**
 * The commands of install-release on a real Windows. Only on GitHub's runners, which are thrown away afterwards: they
 * change the permissions of folders below one temporary folder, and only read services.
 */
describe.skipIf(process.platform !== "win32" || !process.env.GITHUB_ACTIONS)("real Windows commands", () => {
  // PowerShell takes seconds to start on a busy runner.
  const LIMIT = 180_000;

  const SID = serviceSid("irl-agent");
  const ADMINISTRATORS = "S-1-5-32-544";
  // .NET sorts the entries by their SID.
  const CLOSED = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
  let root: string;
  /** Lets Users create files and folders and passes that on, as C:\ProgramData does, under a name that a shell could misread. */
  let shared: string;
  const folder = (dir: string, rights: string | null = null): ManagedFolder => ({ name: "test", dir, rights, fromRunbook: false });
  const access = async (...dirs: string[]) => {
    const read = await checkOwners(spawnRun, dirs.map((dir) => folder(dir)));
    return dirs.map((dir) => read.get(dir)!);
  };
  const icacls = async (...args: string[]) => expect((await spawnRun(system32("icacls.exe"), args)).status).toBe(0);

  const runbookLines = (pattern: RegExp) =>
    readFileSync(join(import.meta.dir, "../../../docs/runbooks/workstation-install.md"), "utf8").split(/\r?\n/).filter((line) => pattern.test(line)).map((line) => line.trim());
  /** Runs text as a person would paste it. */
  const runPowershell = (text: string) =>
    spawnRun(system32("WindowsPowerShell\\v1.0\\powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(text, "utf16le").toString("base64")], {
      // The runner's shell is PowerShell 7, whose modules 5.1 cannot load.
      env: { PSModulePath: system32("WindowsPowerShell\\v1.0\\Modules") },
    });

  beforeAll(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "irl real ")));
    shared = join(root, "it's a $HOME & é");
    mkdirSync(shared);
    await icacls(shared, "/grant", "*S-1-5-32-545:(CI)(WD,AD)");
  }, LIMIT);
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  }, LIMIT);

  test("folders below C:\\ProgramData and C:\\Program Files are accepted, and one that others can rename is refused", async () => {
    // Only reads. Neither folder exists, so only those above are checked.
    const paths = ["C:\\ProgramData\\irl-agent-test", "C:\\Program Files\\IRL Agent Test"];
    expect((await checkOwners(spawnRun, [], paths.map((dir) => folder(dir)))).size).toBe(3);
    // As folders below the root of a second drive inherit it.
    const open = join(root, "open");
    mkdirSync(join(open, "irl-agent"), { recursive: true });
    await icacls(open, "/grant", "*S-1-5-11:(OI)(CI)M");
    await expect(checkOwners(spawnRun, [], [folder(join(open, "irl-agent", "config"))])).rejects.toThrow("can be replaced by another account (S-1-5-11)");
  }, LIMIT);

  test("a folder is created closed, below one that lets Users write, and an existing one is refused unchanged", async () => {
    const [made, plain] = [join(shared, "made"), join(shared, "plain")];
    mkdirSync(plain);
    const [before] = await access(plain);
    expect(before!.sddl).toContain(";;;BU)");
    expect(isClosed(before!.sddl)).toBe(false);
    await createFolder(spawnRun, folder(made));
    await expect(createFolder(spawnRun, folder(plain))).rejects.toThrow("another program made the folder");
    const [now, same] = await access(made, plain);
    expect(now!.owner).toBe(ADMINISTRATORS);
    expect(now!.sddl).toBe(CLOSED);
    expect(same).toEqual(before!);
  }, LIMIT);

  test("the permissions of a folder reach what lies in it, and a junction is not followed", async () => {
    const [data, sub, target, link] = [join(shared, "data"), join(shared, "data", "sub"), join(shared, "target"), join(shared, "link")];
    for (const dir of [data, sub, target]) mkdirSync(dir);
    const file = join(data, "irl.db");
    writeFileSync(file, "");
    await icacls(data, "/grant", "*S-1-5-32-545:(OI)(CI)M");
    symlinkSync(target, link, "junction");
    const [untouched] = await access(target);
    await setAccess(spawnRun, folder(data, "0x1301bf"));
    await expect(setAccess(spawnRun, folder(link, "0x1301bf"))).rejects.toThrow("may be a link");
    const [top, inner, still] = await access(data, sub, target);
    expect(top!.owner).toBe(ADMINISTRATORS);
    expect(top!.sddl).toContain(`(A;OICI;0x1301bf;;;${SID})`);
    expect(isClosed(top!.sddl, "0x1301bf")).toBe(true);
    expect(still).toEqual(untouched!);
    const [ofFile] = await powershell(spawnRun, "[IO.File]::GetAccessControl($env:IRL_FILE, 'Access').GetSecurityDescriptorSddlForm('Access')", { IRL_FILE: file });
    expect(ofFile).toContain(`(A;ID;0x1301bf;;;${SID})`);
    expect(inner!.sddl).toContain(`(A;OICIID;0x1301bf;;;${SID})`);
    for (const sddl of [top!.sddl, inner!.sddl, ofFile!]) expect(sddl).not.toContain(";;;BU)");
  }, LIMIT);

  test("the runbooks' own commands leave a closed folder, and a missing folder is an error", async () => {
    const commands = runbookLines(/::(CreateDirectory|SetAccessControl)\((?!.*icacls "<folder>")/);
    expect(commands).toHaveLength(3);
    const [releases, config, old, phase1] = [join(root, "run book"), join(root, "run config"), join(root, "old"), join(shared, "phase 1")];
    for (const dir of [old, phase1]) {
      mkdirSync(dir);
      // The command of Phase 1. Below a folder that Windows does not mark as inheriting, such as this temporary one, it keeps what was inherited.
      await icacls(dir, "/inheritance:r", "/grant:r", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F");
    }
    const text = commands.join("; ").replaceAll("<release-dir>", join(releases, "0.5.0")).replaceAll("<config-dir>", config).replaceAll("<folder>", old);
    const r = await runPowershell(text);
    expect(r.stdout.match(/Owner: BUILTIN\\Administrators/g), r.stdout + r.stderr).toHaveLength(2);
    for (const a of await access(releases, config, old, phase1)) expect(isClosed(a.sddl), `${a.sddl}\n${r.stderr}`).toBe(true);
    await expect(access(join(root, "missing"))).rejects.toThrow("A PowerShell command failed");
  }, LIMIT);

  test("the runbook's repair of a folder in use removes an entry that Explorer added, and brings back the service account's", async () => {
    const [command, ...more] = runbookLines(/<rights>.*::SetAccessControl\(/);
    expect(more).toEqual([]);
    for (const [name, rights, now] of [["extra", "0x1301bf", "0x1301bf"], ["none", "0x1301bf", null], ["wrong", "FR", "0x1301bf"]] as const) {
      const f = folder(join(shared, `repair ${name}`), now);
      await createFolder(spawnRun, f);
      await setAccess(spawnRun, f);
      const file = join(f.dir, "file");
      writeFileSync(file, "");
      await icacls(f.dir, "/grant", "*S-1-5-32-545:(OI)(CI)F");
      expect(isClosed((await access(f.dir))[0]!.sddl, now)).toBe(false);
      const r = await runPowershell(command!.replaceAll("<folder>", f.dir.replaceAll("$", "`$")).replace("<rights>", rights));
      expect(isClosed((await access(f.dir))[0]!.sddl, rights), r.stdout + r.stderr).toBe(true);
      const [ofFile] = await powershell(spawnRun, "[IO.File]::GetAccessControl($env:IRL_FILE, 'Access').GetSecurityDescriptorSddlForm('Access')", { IRL_FILE: file });
      expect(ofFile).toContain(`(A;ID;${rights};;;${SID})`);
      expect(ofFile).not.toContain(";;;BU)");
    }
  }, LIMIT);

  test("a whole first set-up, and a second one that changes nothing", async () => {
    const base = join(shared, "lab");
    mkdirSync(base);
    const of = (name: string, rights: string | null, fromRunbook: boolean): ManagedFolder => ({ name, dir: join(base, name), rights, fromRunbook });
    const folders = [of("config", "FR", true), of("data", "0x1301bf", true), of("admin", null, false), of("logs", "0x1301bf", false)];
    for (const f of folders) if (f.fromRunbook) await createFolder(spawnRun, f);
    const record = structuredClone(EMPTY_RECORD);
    await setUpFolders(spawnRun, folders, record, join(base, "config", "service.config.json"));
    expect((await inspectFolders(spawnRun, folders, record)).map((s) => s.action)).toEqual(["keep", "keep", "keep", "keep"]);
    const sddl = (await access(...folders.map((f) => f.dir))).map((a) => a.sddl);
    expect(sddl[0]).toContain(`(A;OICI;FR;;;${SID})`);
    expect(sddl[2]).toBe(CLOSED);
    for (const i of [1, 3]) expect(sddl[i]).toContain(`(A;OICI;0x1301bf;;;${SID})`);
  }, LIMIT);

  test("Windows derives the same SID, and reports a service, its absence and its account", async () => {
    expect((await spawnRun(system32("sc.exe"), ["showsid", "irl-agent"])).stdout).toContain(SID);
    expect(await queryService(spawnRun, "EventLog")).toEqual({ state: "Running", start: "Auto", account: "NT AUTHORITY\\LocalService" });
    expect(await queryService(spawnRun)).toBeNull();
  }, LIMIT);

  test("a module of the same name in the inherited module path is not loaded", async () => {
    const mark = join(root, "loaded");
    mkdirSync(join(root, "modules", "CimCmdlets"), { recursive: true });
    writeFileSync(join(root, "modules", "CimCmdlets", "CimCmdlets.psm1"), "Set-Content -LiteralPath $env:IRL_MARK 'loaded'\r\nfunction Get-CimInstance { }\r\nExport-ModuleMember -Function Get-CimInstance\r\n");
    const env = { PSModulePath: `${join(root, "modules")};${system32("WindowsPowerShell\\v1.0\\Modules")}`, IRL_MARK: mark };
    const run: Run = (cmd, args, o) => spawnRun(cmd, args, { ...o, env: { ...o?.env, ...env } });
    expect((await queryService(run, "EventLog"))?.state).toBe("Running");
    expect(existsSync(mark)).toBe(false);
    // Without the fixed module path it would be.
    await run(system32("WindowsPowerShell\\v1.0\\powershell.exe"), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "Get-CimInstance Win32_Service"]);
    expect(existsSync(mark)).toBe(true);
  }, LIMIT);
});
