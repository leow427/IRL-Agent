import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { checkFolders, loadConfig, parseConfig } from "../src/config";

const valid = {
  listen: { host: "127.0.0.1", port: 8787, health_port: 8788 },
  data_dir: "<data-dir>",
  secrets_dir: "<secrets-dir>",
  lab_time_zone: "America/Chicago",
  engine: { base_url: "http://127.0.0.1:8080", api_key_file: "<secrets-dir>/engine.key", upstream_model: "fake-model", request_stream_usage: false },
  model: { public_name: "irl", context_tokens: 32768, max_output_tokens: 4096 },
};

test("parses a valid configuration", () => {
  expect(parseConfig(valid)).toEqual(valid);
});

test("applies the defaults", () => {
  const c = parseConfig({
    data_dir: "d",
    secrets_dir: "s",
    lab_time_zone: "America/Chicago",
    engine: { api_key_file: "k", upstream_model: "m" },
    model: { context_tokens: 1000, max_output_tokens: 100 },
  });
  expect(c.listen).toEqual({ host: "127.0.0.1", port: 8787, health_port: 8788 });
  expect(c.engine.base_url).toBe("http://127.0.0.1:8080");
  expect(c.engine.request_stream_usage).toBe(false);
  expect(c.model.public_name).toBe("irl");
});

test("refuses a non-loopback listen host", () => {
  expect(() => parseConfig({ ...valid, listen: { host: "0.0.0.0", port: 8787 } })).toThrow();
  expect(() => parseConfig({ ...valid, listen: { host: "192.168.1.10", port: 8787 } })).toThrow();
});

test("refuses a non-loopback engine address", () => {
  expect(() => parseConfig({ ...valid, engine: { ...valid.engine, base_url: "http://10.0.0.5:8080" } })).toThrow();
  expect(() => parseConfig({ ...valid, engine: { ...valid.engine, base_url: "http://127.0.0.1.example.com:8080" } })).toThrow();
  expect(() => parseConfig({ ...valid, engine: { ...valid.engine, base_url: "not a url" } })).toThrow();
  expect(() => parseConfig({ ...valid, engine: { ...valid.engine, base_url: "file://127.0.0.1/x" } })).toThrow();
});

test("accepts 127.0.0.1, ::1 and localhost", () => {
  for (const host of ["127.0.0.1", "::1", "localhost"]) expect(parseConfig({ ...valid, listen: { host, port: 8787 } }).listen.host).toBe(host);
  for (const base_url of ["http://127.0.0.1:8080", "http://[::1]:8080", "http://localhost:8080"])
    expect(parseConfig({ ...valid, engine: { ...valid.engine, base_url } }).engine.base_url).toBe(base_url);
});

test("refuses an unknown time zone", () => {
  expect(() => parseConfig({ ...valid, lab_time_zone: "Mars/Olympus" })).toThrow();
});

test("accepts port 0, which picks a free port", () => {
  expect(parseConfig({ ...valid, listen: { host: "127.0.0.1", port: 0 } }).listen.port).toBe(0);
});

test("normalizes engine.base_url to its origin", () => {
  expect(parseConfig({ ...valid, engine: { ...valid.engine, base_url: "http://127.0.0.1:8080/" } }).engine.base_url).toBe("http://127.0.0.1:8080");
});

test("refuses a engine.base_url with a path, query, fragment or credentials", () => {
  for (const base_url of ["http://127.0.0.1:8080/v1", "http://127.0.0.1:8080/?a=1", "http://127.0.0.1:8080/#x", "http://u:p@127.0.0.1:8080", "http://u@127.0.0.1:8080"])
    expect(() => parseConfig({ ...valid, engine: { ...valid.engine, base_url } })).toThrow();
});

test("refuses unknown keys at every level", () => {
  expect(() => parseConfig({ ...valid, extra: 1 })).toThrow();
  expect(() => parseConfig({ ...valid, listen: { ...valid.listen, extra: 1 } })).toThrow();
  expect(() => parseConfig({ ...valid, engine: { ...valid.engine, request_stream_usag: true } })).toThrow();
  expect(() => parseConfig({ ...valid, model: { ...valid.model, extra: 1 } })).toThrow();
});

test("names the rename when a Phase 1 configuration still has a strata section", () => {
  const { engine, ...rest } = valid;
  expect(() => parseConfig({ ...rest, strata: engine })).toThrow('Rename it to "engine"');
});

test("refuses bad ports and token limits", () => {
  for (const port of [-1, 65536, 80.5]) expect(() => parseConfig({ ...valid, listen: { host: "127.0.0.1", port } })).toThrow();
  expect(() => parseConfig({ ...valid, model: { ...valid.model, max_output_tokens: 0 } })).toThrow();
});

test("loadConfig reads a JSON file, and config.example.json parses", () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify(valid));
    expect(loadConfig(path)).toEqual(valid);
    writeFileSync(path, "\uFEFF" + JSON.stringify(valid)); // PowerShell 5.1 writes a BOM
    expect(loadConfig(path)).toEqual(valid);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const example = loadConfig(join(import.meta.dir, "..", "config.example.json"));
  expect(example.data_dir).toBe("<data-dir>");
  expect(example.lab_time_zone).toBe("America/Chicago");
  // The values the workstation runs since 2026-12-24 (D-49, D-50); the output cap covers reasoning and answer.
  expect(example.engine.upstream_model).toBe("muse-glimmer-1.5-30b");
  expect(example.engine.request_stream_usage).toBe(false);
  expect(example.model).toEqual({ public_name: "irl", context_tokens: 470588, max_output_tokens: 131072 });
});

const win = (over: Record<string, unknown>) => parseConfig({ ...valid, data_dir: "C:\\irl\\data", secrets_dir: "C:\\irl\\secrets", ...over });
const CONFIG = "C:\\irl\\config\\service.config.json";
const PQ_KEY = `age1pq1${"q".repeat(1900)}`;

test("Review Focus 1: the managed folders are distinct, none lies inside another, and the configuration lies in none", () => {
  const check = (over: Record<string, unknown>, configPath = CONFIG) => () => checkFolders(win(over), configPath, win32);
  const layout = {
    admin_dir: "C:\\irl\\admin",
    logs_dir: "C:\\irl\\logs",
    install_dir: "C:\\irl\\install",
    backup: { destination_dir: "D:\\backups", recipients: [PQ_KEY] },
  };
  expect(check(layout)).not.toThrow();
  expect(check({ ...layout, admin_dir: "C:\\irl\\data\\admin" })).toThrow("admin_dir and data_dir");
  expect(check({ ...layout, data_dir: "C:\\irl\\admin\\data" })).toThrow("admin_dir and data_dir");
  expect(check({ ...layout, logs_dir: "c:\\IRL\\Install" })).toThrow("logs_dir and install_dir");
  expect(check({ ...layout, secrets_dir: "C:\\irl\\data" })).toThrow("data_dir and secrets_dir");
  expect(check({ ...layout, backup: { ...layout.backup, destination_dir: "C:\\irl\\secrets\\b" } })).toThrow("secrets_dir and backup.destination_dir");
  // Without admin_dir too: the install folder is served to anyone, so it must never be the secrets folder.
  expect(check({ install_dir: "C:\\irl\\secrets" })).toThrow("secrets_dir and install_dir");

  const inData = "C:\\irl\\data\\service.config.json";
  expect(check(layout, inData)).toThrow(
    'Move the configuration out of the data folder first: Move-Item "C:\\irl\\data\\service.config.json" "C:\\irl\\config\\service.config.json"',
  );
  expect(check(layout, "C:\\irl\\logs\\x\\service.config.json")).toThrow("must not lie inside logs_dir");
  // The Phase 1 layout, and a fixture that keeps everything in one folder.
  expect(check({ secrets_dir: "C:\\irl\\data" }, inData)).not.toThrow();
  // A configuration folder that contains the others.
  expect(check(layout, "C:\\irl\\service.config.json")).not.toThrow();
});

test("loadConfig applies the folder rule", () => {
  // The real path, because Windows CI gives a temporary folder with a short name, which is refused.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-test-")));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ ...valid, data_dir: dir, secrets_dir: `${dir}-secrets`, admin_dir: `${dir}-admin` }));
    expect(() => loadConfig(path)).toThrow("Move the configuration out of the data folder first");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Review Focus 1: a Windows path that could name another folder than it seems to is refused", () => {
  const check = (over: Record<string, unknown>, configPath = CONFIG) => () => checkFolders(win({ admin_dir: "C:\\irl\\admin", ...over }), configPath, win32);
  const backup = (destination_dir: string) => ({ backup: { destination_dir, recipients: [PQ_KEY] } });
  for (const bad of [
    "x\\y",
    "C:x",
    "\\irl\\data\\admin",
    "/irl/data/admin",
    "C:\\irl\\data.",
    "C:\\irl\\data ",
    "C:\\irl\\data.\\admin",
    "C:\\irl\\x\\..\\data",
    "C:\\irl\\\\data",
    "\\\\?\\C:\\irl\\data",
    "\\\\.\\C:\\irl\\data",
    "\\\\localhost\\C$\\irl\\data",
    "C:\\irl\\DATA~1\\admin",
    "C:\\irl\\data::$INDEX_ALLOCATION\\admin",
  ]) {
    for (const key of ["admin_dir", "data_dir", "secrets_dir", "logs_dir", "install_dir"]) expect(check({ [key]: bad })).toThrow(`${key} must be`);
    expect(check(backup(bad))).toThrow("backup.destination_dir must be");
    expect(check({ release: { allowed_signers_file: bad } })).toThrow("release.allowed_signers_file must be");
  }
  // A network share is for backups only.
  const share = "\\\\server\\share\\irl";
  for (const key of ["admin_dir", "data_dir", "secrets_dir", "logs_dir", "install_dir"]) expect(check({ [key]: share })).toThrow(`${key} must be`);
  expect(check({ release: { allowed_signers_file: `${share}\\allowed_signers` } })).toThrow("release.allowed_signers_file must be");
  for (const folder of ["C:\\irl\\config.", "\\\\?\\C:\\irl\\config", share]) expect(check({}, `${folder}\\service.config.json`)).toThrow("The configuration path must be");
  for (const good of ["D:/backups", "D:\\My backups\\irl.agent", "D:\\", "\\\\server\\share\\irl"]) expect(check(backup(good))).not.toThrow();
  // Phases 1 to 4: the two old folders may be relative.
  expect(() => checkFolders(parseConfig({ ...valid, data_dir: "data", secrets_dir: "secrets" }), CONFIG, win32)).not.toThrow();
  // POSIX paths, off Windows only.
  const posixConfig = parseConfig({ ...valid, data_dir: "/t/data", secrets_dir: "/t/secrets", admin_dir: "/t/admin" });
  expect(() => checkFolders(posixConfig, "/t/config.json", posix)).not.toThrow();
  expect(() => checkFolders(posixConfig, CONFIG, win32)).toThrow("must be");
  expect(() => win({ backup: { destination_dir: "D:\\b", recipients: [PQ_KEY], age_path: "age.exe" } })).toThrow("absolute");
});

test("the trust file must lie in the configuration file's folder", () => {
  const check = (file: string) => () => checkFolders(win({ release: { allowed_signers_file: file } }), CONFIG, win32);
  expect(check("C:\\IRL\\config\\allowed_signers")).not.toThrow();
  for (const file of ["C:\\irl\\data\\allowed_signers", "C:\\irl\\config\\sub\\allowed_signers"])
    expect(check(file)).toThrow("release.allowed_signers_file");
});

test("the watchdog section needs an engine on 127.0.0.1, a task name and an image name", () => {
  const withEngine = (base_url: string, watchdog?: unknown) => () => win({ engine: { ...valid.engine, base_url }, watchdog });
  const watchdog = { engine_task_name: "Engine" };
  expect(withEngine("http://127.0.0.1:8080", watchdog)().watchdog).toEqual({ engine_task_name: "Engine", engine_image: "basalt.exe" });
  for (const url of ["http://localhost:8080", "http://[::1]:8080"]) {
    expect(withEngine(url, watchdog)).toThrow("127.0.0.1");
    expect(withEngine(url)).not.toThrow();
  }
  expect(() => win({ watchdog: { engine_task_name: "" } })).toThrow();
  for (const engine_image of ["basalt", "C:\\x\\basalt.exe", "../basalt.exe", ".exe"]) expect(() => win({ watchdog: { ...watchdog, engine_image } })).toThrow();
});

test("health_port may be 0 and may not equal port unless both are 0", () => {
  const listen = (l: object) => () => win({ listen: l }).listen.health_port;
  expect(listen({ health_port: 0 })()).toBe(0);
  expect(listen({ port: 0, health_port: 0 })()).toBe(0);
  expect(listen({ port: 9000, health_port: 9000 })).toThrow("listen.health_port");
  expect(listen({ port: 8788 })).toThrow("listen.health_port");
});

test("backup recipients are one to four age post-quantum public keys, and a private key is refused without quoting it", () => {
  const recipients = (keys: string[]) => () => win({ backup: { destination_dir: "D:\\b", recipients: keys } }).backup!;
  // age lies beside the running program, where the release puts it.
  expect(recipients([PQ_KEY])().age_path).toBe(join(process.execPath, "..", "age.exe"));
  expect(recipients(Array(4).fill(PQ_KEY))).not.toThrow();
  expect(recipients(Array(5).fill(PQ_KEY))).toThrow();
  expect(recipients([])).toThrow();
  for (const bad of [`age1${"q".repeat(58)}`, `${PQ_KEY}\n`, `${PQ_KEY}b`, `age1pq1${"q".repeat(4000)}`]) expect(recipients([bad])).toThrow();
  let message = "";
  try {
    recipients(["AGE-SECRET-KEY-PQ-1EXAMPLE"])();
  } catch (e) {
    message = (e as Error).message;
  }
  expect(message).toContain("private key must never be on the workstation");
  expect(message).not.toContain("1EXAMPLE");
  expect(() => win({ backup: { destination_dir: "D:\\b" } })).toThrow();
  expect(() => win({ backup: { recipients: [PQ_KEY] } })).toThrow();
});

test("notify_url follows the same rule, may have a path, and is not quoted in the refusal", () => {
  expect(win({ notify_url: "https://push.example.org/made-up-topic" }).notify_url).toBe("https://push.example.org/made-up-topic");
  for (const bad of ["http://push.example.org/made-up-topic", "https://push.example.org/made-up-topic?a=1", "made-up-topic"]) {
    expect(() => win({ notify_url: bad })).toThrow("The address for messages");
    expect(() => win({ notify_url: bad })).not.toThrow("made-up-topic");
  }
});

test("booking_site_url follows the same rule and may have a path", () => {
  expect(win({ booking_site_url: "https://lab.example.org/book/" }).booking_site_url).toBe("https://lab.example.org/book");
  expect(win({ booking_site_url: "https://book.example.org" }).booking_site_url).toBe("https://book.example.org");
  for (const bad of ["http://book.example.org", "https://book.example.org/?a=1", "https://u:p@book.example.org", "x"]) expect(() => win({ booking_site_url: bad })).toThrow("The address of the booking site");
});

test("public_url follows parseServiceUrl and is kept as an origin", () => {
  expect(win({ public_url: "https://agent.example.org/" }).public_url).toBe("https://agent.example.org");
  for (const bad of ["http://agent.example.org", "https://agent.example.org/x", "x"]) expect(() => win({ public_url: bad })).toThrow("The IRL service address");
});
