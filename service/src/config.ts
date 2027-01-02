import { readFileSync } from "node:fs";
import path from "node:path";
import { LOOPBACK, parseServiceUrl } from "@irl/shared";
import { z } from "zod";

const isTimeZone = (timeZone: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
};

const loopbackUrl = (s: string) => {
  try {
    const u = new URL(s);
    // Origin only: later code appends /v1/..., so a path, query or fragment could reach another engine endpoint.
    const originOnly = u.pathname === "/" && !u.search && !u.hash && !u.username && !u.password;
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK.has(u.hostname) && originOnly;
  } catch {
    return false;
  }
};

const positiveInt = z.number().int().positive();
const port = z.number().int().min(0).max(65535); // 0 picks a free port (tests)

/**
 * An absolute path that names its folder in one way only. Windows reads `C:\a.`, short names, `\\?\` and streams as
 * other spellings of a folder, and a path without a drive depends on where the program started, so none is accepted there.
 */
function isPlainPath(s: string, p: typeof path, allowNetwork = false): boolean {
  if (p.sep === "/") return p.isAbsolute(s);
  const m = /^(?:[a-z]:[\\/]|([\\/]{2}))(.*)$/is.exec(s);
  if (!m) return false;
  const [, network, rest = ""] = m;
  if (!network && rest === "") return true; // a drive's root
  const parts = rest.split(/[\\/]/);
  // A share such as C$ is a local drive by another name.
  if (network && (!allowNetwork || parts.length < 2 || /^[a-z]\$$/i.test(parts[1]!))) return false;
  return parts.every((part) => part !== "" && !/[. ]$|[:*?"<>|~\x00-\x1f]/.test(part));
}

const ageRecipient = z
  .string()
  .max(4000)
  .refine((s) => !/^\s*AGE-SECRET-KEY/i.test(s), { error: "This is a private key. A private key must never be on the workstation.", abort: true })
  // The older X25519 keys are refused too: age warns about them.
  .regex(/^age1pq1[02-9ac-hj-np-z]+$/, "must be an age post-quantum public key, which starts with age1pq1");

/** An address outside the lab that the service calls. It may have a path. The refusal does not quote it. */
const outsideUrl = (name: string) =>
  z.string().transform((s, ctx) => {
    try {
      return parseServiceUrl(s, { path: true }).href.replace(/\/+$/, "");
    } catch (e) {
      ctx.addIssue((e as Error).message.replace("The IRL service address", name));
      return z.NEVER;
    }
  });

const ServiceConfigSchema = z.strictObject({
  listen: z
    .strictObject({
      // Loopback only in Phase 1 (D-11, section 6.5).
      host: z.string().refine((h) => LOOPBACK.has(h), "listen.host must be a loopback address").default("127.0.0.1"),
      port: port.default(8787),
      // The detailed health check, always on 127.0.0.1.
      health_port: port.default(8788),
    })
    .refine((l) => l.health_port !== l.port || l.port === 0, "listen.health_port must differ from listen.port")
    .prefault({}),
  data_dir: z.string().min(1),
  secrets_dir: z.string().min(1),
  lab_time_zone: z.string().refine(isTimeZone, "lab_time_zone must be an IANA time zone name"),
  engine: z.strictObject({
    base_url: z
      .string()
      .refine(loopbackUrl, "engine.base_url must be an http URL on a loopback address, with no path, query or credentials")
      .transform((s) => new URL(s).origin)
      .default("http://127.0.0.1:8080"),
    api_key_file: z.string().min(1),
    upstream_model: z.string().min(1),
    request_stream_usage: z.boolean().default(false),
  }),
  model: z.strictObject({
    public_name: z.string().min(1).default("irl"),
    context_tokens: positiveInt,
    max_output_tokens: positiveInt,
  }),
  // Phase 5. Configuration rather than settings (D-30): a compromised admin device must not change a path or a key.
  // The rules for paths are in checkFolders.
  admin_dir: z.string().optional(),
  logs_dir: z.string().optional(),
  install_dir: z.string().optional(),
  public_url: z
    .string()
    .transform((s, ctx) => {
      try {
        return parseServiceUrl(s).origin;
      } catch (e) {
        ctx.addIssue((e as Error).message);
        return z.NEVER;
      }
    })
    .optional(),
  // The public page where staff book in a browser (D-62). The service calls it; it never calls the service.
  booking_site_url: outsideUrl("The address of the booking site").optional(),
  // Where the alerts and the problem reports are sent for an admin who is away (PA-517, PA-519): the address of a Formspree form.
  notify_url: outsideUrl("The address for messages").optional(),
  watchdog: z
    .strictObject({
      engine_task_name: z.string().min(1),
      engine_image: z.string().regex(/^[^\\/:*?"<>|]+\.exe$/i, "must be a file name ending in .exe").default("basalt.exe"),
    })
    .optional(),
  release: z.strictObject({ allowed_signers_file: z.string() }).optional(),
  backup: z
    .strictObject({
      destination_dir: z.string(),
      recipients: z.array(ageRecipient).min(1).max(4),
      // The release puts age beside the service's own program.
      age_path: z
        .string()
        .refine((s) => isPlainPath(s, path.win32) || isPlainPath(s, path), "must be an absolute path")
        .default(() => path.join(path.dirname(process.execPath), "age.exe")),
    })
    .optional(),
})
  // The watchdog reads IPv4 listeners only.
  .refine((c) => !c.watchdog || new URL(c.engine.base_url).hostname === "127.0.0.1", "engine.base_url must use 127.0.0.1 while the watchdog section is set");

export type ServiceConfig = z.infer<typeof ServiceConfigSchema>;

export function parseConfig(raw: unknown): ServiceConfig {
  // A Phase 1 configuration names the engine section "strata" (renamed on 2026-12-08).
  if (raw !== null && typeof raw === "object" && "strata" in raw)
    throw new Error('The configuration has a section named "strata". Rename it to "engine" in the configuration file, then try again.');
  return ServiceConfigSchema.parse(raw);
}

/** True when target is root or lies under it. win32 compares without case; a path on another drive is outside. */
export function isInside(root: string, target: string, p: typeof path = path): boolean {
  const rel = p.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/**
 * PA-301: the service account can write some of these folders, and programs with more rights trust the others, so no two
 * may overlap. admin_dir marks the Phase 5 layout; without it the configuration may stay in data_dir, as in Phase 1.
 */
export function checkFolders(c: ServiceConfig, configPath: string, p: typeof path = path): void {
  const all: [string, string | undefined][] = [
    ["admin_dir", c.admin_dir],
    ["data_dir", c.data_dir],
    ["secrets_dir", c.secrets_dir],
    ["logs_dir", c.logs_dir],
    ["install_dir", c.install_dir],
    ["backup.destination_dir", c.backup?.destination_dir],
  ];
  const folders = all.filter((f): f is [string, string] => f[1] !== undefined);
  const signers = c.release?.allowed_signers_file;
  const file = p.resolve(configPath);
  const requirePlain = (name: string, s: string) => {
    if (!isPlainPath(s, p, name === "backup.destination_dir"))
      throw new Error(`${name} must be an absolute path in its plain form, such as C:\\folder\\name: no "..", short name or device path, and a network share only for backups.`);
  };
  for (const [name, dir] of folders) if (c.admin_dir !== undefined || (name !== "data_dir" && name !== "secrets_dir")) requirePlain(name, dir);
  if (signers !== undefined) requirePlain("release.allowed_signers_file", signers);
  if (c.admin_dir !== undefined) requirePlain("The configuration path", file);
  for (const [i, [a, aDir]] of folders.entries())
    for (const [b, bDir] of folders.slice(i + 1)) {
      // Earlier phases allowed these two to overlap.
      if (c.admin_dir === undefined && a === "data_dir" && b === "secrets_dir") continue;
      if (isInside(aDir, bDir, p) || isInside(bDir, aDir, p)) throw new Error(`${a} and ${b} must be different folders, and neither may lie inside the other.`);
    }
  const configDir = p.dirname(file);
  if (c.admin_dir !== undefined) {
    if (isInside(c.data_dir, configDir, p))
      throw new Error(`Move the configuration out of the data folder first: Move-Item "${file}" "${p.join(p.dirname(c.data_dir), "config", p.basename(file))}"`);
    for (const [name, dir] of folders) if (isInside(dir, configDir, p)) throw new Error(`The configuration file must not lie inside ${name}.`);
  }
  if (signers !== undefined && p.relative(configDir, p.dirname(signers)) !== "") throw new Error("release.allowed_signers_file must lie in the configuration file's own folder.");
}

export function loadConfig(path: string): ServiceConfig {
  // Strip one leading BOM: PowerShell 5.1 writes one.
  const config = parseConfig(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  checkFolders(config, path);
  return config;
}
