import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Run, writeNew } from "@irl/shared";
import { isRealFolder, renameFlushed } from "./admin-files";
import { escapeXml, powershell, setupLimited, system32 } from "./windows";

export const SERVICE_NAME = "irl-agent";
/** The virtual account of the service (PA-301). Windows knows it only while the service is installed. */
export const SERVICE_ACCOUNT = `NT SERVICE\\${SERVICE_NAME}`;
export const INSTALL_ROOT = "C:\\Program Files\\IRL Agent";

const STOP_WAIT_MS = 30_000;

/** The SID that Windows derives from a service's name, so permissions can name the account before the service exists. */
export function serviceSid(name: string): string {
  const hash = createHash("sha1").update(Buffer.from(name.toUpperCase(), "utf16le")).digest();
  return `S-1-5-80-${[0, 4, 8, 12, 16].map((at) => hash.readUInt32LE(at)).join("-")}`;
}

/** The words of Win32_Service, which Windows does not translate. */
export type ServiceState = { state: string; start: string; account: string };

const QUERY =
  "$s = Get-CimInstance Win32_Service -Filter ('Name=''' + $env:IRL_SERVICE + ''''); " +
  "if ($null -eq $s) { 'absent' } else { [string]$s.State; [string]$s.StartMode; [string]$s.StartName; 'end' }";

/** The service as Windows reports it, or null when it is not installed. Throws when Windows does not say. */
export async function queryService(run: Run, name = SERVICE_NAME): Promise<ServiceState | null> {
  const lines = await powershell(run, QUERY, { IRL_SERVICE: name });
  if (lines.length === 1 && lines[0] === "absent") return null;
  const [state, start, account, end] = lines;
  if (lines.length !== 4 || end !== "end") throw new Error(`Windows did not report the state of the service ${name}.`);
  return { state: state!, start: start!, account: account! };
}

/** The numbers of ServiceControllerStatus and ServiceStartMode, which no language of Windows changes. */
export const SERVICE_CODES = { stopped: 1, startPending: 2, running: 4, automatic: 2 };
export type ServiceCodes = { status: number; start: number };

const CODES = "$s = Get-Service -Name $env:IRL_SERVICE; [int]$s.Status; [int]$s.StartType; 'end'";

/** The service as numbers, or null when Windows does not say, which includes a service that is not installed. */
export async function serviceCodes(run: Run, name = SERVICE_NAME): Promise<ServiceCodes | null> {
  const lines = await powershell(run, CODES, { IRL_SERVICE: name }).catch(() => []);
  if (lines.length !== 3 || lines[2] !== "end" || !/^\d+$/.test(lines[0]!) || !/^\d+$/.test(lines[1]!)) return null;
  return { status: Number(lines[0]), start: Number(lines[1]) };
}

/** The exit status of sc.exe can be a false 0 (Run), so callers look at the service afterwards. */
const sc = (run: Run, ...args: string[]) => setupLimited(run)(system32("sc.exe"), args);

export async function setStartType(run: Run, type: "auto" | "disabled"): Promise<void> {
  const r = await sc(run, "config", SERVICE_NAME, "start=", type);
  if ((await queryService(run))?.start !== { auto: "Auto", disabled: "Disabled" }[type]) throw new Error(`The start type of the service ${SERVICE_NAME} could not be set to ${type} (sc.exe status ${r.status}).`);
}

/** Runs the service as its own account, and disables it in the same call. */
export async function setServiceAccount(run: Run): Promise<void> {
  await sc(run, "config", SERVICE_NAME, "start=", "disabled", "obj=", SERVICE_ACCOUNT);
  await checkServiceAccount(run);
}

export const hasOwnAccount = (s: ServiceState | null): boolean => s?.account.toLowerCase() === SERVICE_ACCOUNT.toLowerCase();

/** Throws unless the service is stopped, disabled and set to its own account. */
export async function checkServiceAccount(run: Run): Promise<void> {
  const s = await queryService(run);
  if (!s || !hasOwnAccount(s)) throw new Error(`The service ${SERVICE_NAME} is set to the account ${s?.account ?? "(none)"} and not to ${SERVICE_ACCOUNT}.`);
  if (s.state !== "Stopped" || s.start !== "Disabled") throw new Error(`The service ${SERVICE_NAME} was started or enabled by another program.`);
}

/** Stops the service and waits. Disable it first, or Windows may start it again after a crash. */
export async function stopService(d: { run: Run; now: () => number; sleep: (ms: number) => Promise<unknown> }): Promise<void> {
  const until = d.now() + STOP_WAIT_MS;
  for (;;) {
    const s = await queryService(d.run);
    if (s?.state === "Stopped") return;
    if (d.now() >= until) throw new Error(`The service ${SERVICE_NAME} did not stop within ${STOP_WAIT_MS / 1000} seconds.`);
    // A service takes no command while a start or a stop is pending.
    if (s?.state === "Running" || s?.state === "Paused") await sc(d.run, "stop", SERVICE_NAME);
    await d.sleep(1000);
  }
}

export async function startWindowsService(run: Run): Promise<void> {
  // Without a time limit: Windows waits for the new program, which a virus scanner may hold, and has a limit of its own.
  const r = await run(system32("sc.exe"), ["start", SERVICE_NAME]);
  if (r.status !== 0) throw new Error(`Windows did not start the service ${SERVICE_NAME} (sc.exe status ${r.status}).`);
}

const winswFile = (installRoot: string, extension: "exe" | "xml") => join(installRoot, "winsw", `${SERVICE_NAME}.${extension}`);
const serviceProgram = (releaseDir: string) => join(releaseDir, "service", "irl-service.exe");

/** PA-302. The service starts by hand only until install-release has given it its own account. */
export const winswXml = (o: { releaseDir: string; configPath: string; logsDir: string }): string => `<?xml version="1.0" encoding="utf-8"?>
<service>
  <id>${SERVICE_NAME}</id>
  <name>IRL Agent</name>
  <description>The lab's gateway and scheduler for the shared model.</description>
  <executable>${escapeXml(serviceProgram(o.releaseDir))}</executable>
  <arguments>${escapeXml(`--config "${o.configPath}"`)}</arguments>
  <startmode>Manual</startmode>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <onfailure action="restart" delay="60 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>15 sec</stoptimeout>
  <logpath>${escapeXml(o.logsDir)}</logpath>
  <log mode="roll-by-time">
    <pattern>yyyyMMdd</pattern>
  </log>
</service>
`;

/** Points WinSW at a release. The service must be stopped. */
export function writeWinsw(installRoot: string, o: { releaseDir: string; configPath: string; logsDir: string }): void {
  const [exe, xml] = [winswFile(installRoot, "exe"), winswFile(installRoot, "xml")];
  const folder = join(installRoot, "winsw");
  mkdirSync(folder, { recursive: true });
  if (!isRealFolder(folder)) throw new Error(`${folder} must be a folder, and neither it nor a folder above it may be a link.`);
  writeNew(exe, readFileSync(join(o.releaseDir, "service", "winsw.exe")));
  writeNew(xml, winswXml(o));
  renameFlushed(`${exe}.new`, exe);
  renameFlushed(`${xml}.new`, xml);
}

/** Creates the Windows service, which must not exist yet. */
export async function createService(run: Run, installRoot: string): Promise<void> {
  // Without a time limit: a virus scanner may look at the new program first.
  const r = await run(winswFile(installRoot, "exe"), ["install"]);
  if (!(await queryService(run))) throw new Error(`WinSW did not install the service ${SERVICE_NAME} (status ${r.status}). ${r.stderr.trim()}`);
}

export const WINSW_REMEDY = 'Follow "When irl-agent.xml is missing or cannot be read" in docs/runbooks/workstation-install.md.';

/** The release and the configuration that the WinSW file names, or null when there is no such file. */
export function readInstalled(installRoot: string): { version: string; configPath: string } | null {
  const file = winswFile(installRoot, "xml");
  let xml: string;
  try {
    xml = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const value = (name: string) =>
    (new RegExp(`<${name}>(.*)</${name}>`).exec(xml)?.[1] ?? "").replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
  const version = /[\\/]releases[\\/](\d+\.\d+\.\d+)[\\/]service[\\/]irl-service\.exe$/.exec(value("executable"))?.[1];
  const configPath = /^--config "(.+)"$/.exec(value("arguments"))?.[1];
  if (!version || !configPath) throw new Error(`${file} cannot be read. Do not delete it, because install-release would then forget the release before. ${WINSW_REMEDY}`);
  return { version, configPath };
}
