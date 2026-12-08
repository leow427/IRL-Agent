import { readFileSync } from "node:fs";
import { z } from "zod";

// Loopback only in Phase 1 (D-11, section 6.5). URL.hostname brackets IPv6 addresses.
const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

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

const ServiceConfigSchema = z.strictObject({
  listen: z
    .strictObject({
      host: z.string().refine((h) => LOOPBACK.has(h), "listen.host must be a loopback address").default("127.0.0.1"),
      port: z.number().int().min(0).max(65535).default(8787), // 0 picks a free port (tests)
    })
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
});

export type ServiceConfig = z.infer<typeof ServiceConfigSchema>;

export function parseConfig(raw: unknown): ServiceConfig {
  return ServiceConfigSchema.parse(raw);
}

export function loadConfig(path: string): ServiceConfig {
  // Strip one leading BOM: PowerShell 5.1 writes one.
  return parseConfig(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
}
