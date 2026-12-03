import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parseConfig } from "../src/config";

const valid = {
  listen: { host: "127.0.0.1", port: 8787 },
  data_dir: "<data-dir>",
  secrets_dir: "<secrets-dir>",
  lab_time_zone: "America/Chicago",
  strata: { base_url: "http://127.0.0.1:8080", api_key_file: "<secrets-dir>/strata.key", upstream_model: "fake-model", request_stream_usage: false },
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
    strata: { api_key_file: "k", upstream_model: "m" },
    model: { context_tokens: 1000, max_output_tokens: 100 },
  });
  expect(c.listen).toEqual({ host: "127.0.0.1", port: 8787 });
  expect(c.strata.base_url).toBe("http://127.0.0.1:8080");
  expect(c.strata.request_stream_usage).toBe(false);
  expect(c.model.public_name).toBe("irl");
});

test("refuses a non-loopback listen host", () => {
  expect(() => parseConfig({ ...valid, listen: { host: "0.0.0.0", port: 8787 } })).toThrow();
  expect(() => parseConfig({ ...valid, listen: { host: "192.168.1.10", port: 8787 } })).toThrow();
});

test("refuses a non-loopback Strata address", () => {
  expect(() => parseConfig({ ...valid, strata: { ...valid.strata, base_url: "http://10.0.0.5:8080" } })).toThrow();
  expect(() => parseConfig({ ...valid, strata: { ...valid.strata, base_url: "http://127.0.0.1.example.com:8080" } })).toThrow();
  expect(() => parseConfig({ ...valid, strata: { ...valid.strata, base_url: "not a url" } })).toThrow();
  expect(() => parseConfig({ ...valid, strata: { ...valid.strata, base_url: "file://127.0.0.1/x" } })).toThrow();
});

test("accepts 127.0.0.1, ::1 and localhost", () => {
  for (const host of ["127.0.0.1", "::1", "localhost"]) expect(parseConfig({ ...valid, listen: { host, port: 8787 } }).listen.host).toBe(host);
  for (const base_url of ["http://127.0.0.1:8080", "http://[::1]:8080", "http://localhost:8080"])
    expect(parseConfig({ ...valid, strata: { ...valid.strata, base_url } }).strata.base_url).toBe(base_url);
});

test("refuses an unknown time zone", () => {
  expect(() => parseConfig({ ...valid, lab_time_zone: "Mars/Olympus" })).toThrow();
});

test("accepts port 0, which picks a free port", () => {
  expect(parseConfig({ ...valid, listen: { host: "127.0.0.1", port: 0 } }).listen.port).toBe(0);
});

test("normalizes strata.base_url to its origin", () => {
  expect(parseConfig({ ...valid, strata: { ...valid.strata, base_url: "http://127.0.0.1:8080/" } }).strata.base_url).toBe("http://127.0.0.1:8080");
});

test("refuses a strata.base_url with a path, query, fragment or credentials", () => {
  for (const base_url of ["http://127.0.0.1:8080/v1", "http://127.0.0.1:8080/?a=1", "http://127.0.0.1:8080/#x", "http://u:p@127.0.0.1:8080", "http://u@127.0.0.1:8080"])
    expect(() => parseConfig({ ...valid, strata: { ...valid.strata, base_url } })).toThrow();
});

test("refuses unknown keys at every level", () => {
  expect(() => parseConfig({ ...valid, extra: 1 })).toThrow();
  expect(() => parseConfig({ ...valid, listen: { ...valid.listen, extra: 1 } })).toThrow();
  expect(() => parseConfig({ ...valid, strata: { ...valid.strata, request_stream_usag: true } })).toThrow();
  expect(() => parseConfig({ ...valid, model: { ...valid.model, extra: 1 } })).toThrow();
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
  // The values recorded at the workstation session (D-50); the output cap covers reasoning and answer.
  expect(example.strata.upstream_model).toBe("qwen3.8-flash-next-iq3_s");
  expect(example.strata.request_stream_usage).toBe(false);
  expect(example.model).toEqual({ public_name: "irl", context_tokens: 262144, max_output_tokens: 32768 });
});
