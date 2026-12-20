import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock } from "../../src/clock";
import { runSetup, type SetupIo } from "../../src/cli/setup";
import { startService } from "../../src/main";
import { STUDENT_ID_KEY_FILE } from "../../src/secrets";
import { sseCompletion, startFakeEngine } from "../support/fake-engine";
import { createFakeProbe } from "../support/harness";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/** Section 19, Phase 1: the owner can enroll a device and use the model through the service, here over real HTTP. */
test("Phase 1 end to end: setup, enroll, models, streamed chat, status, release, usage, audit, stop", async () => {
  const engine = await startFakeEngine(sseCompletion("hello from the fake", { prompt_tokens: 11, completion_tokens: 7 }));
  cleanups.push(engine.stop);
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-e2e-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = join(dir, "secrets");
  const configPath = join(dir, "service.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      listen: { host: "127.0.0.1", port: 0, health_port: 0 },
      data_dir: join(dir, "data"),
      secrets_dir: secrets,
      lab_time_zone: "America/Chicago",
      engine: { base_url: engine.baseUrl, api_key_file: join(secrets, "engine-api-key"), upstream_model: "fake-upstream-model" },
      model: { public_name: "irl", context_tokens: 262144, max_output_tokens: 32768 },
    }),
  );

  // Setup, as the owner runs it: elevated (injected), real clock so the printed code is still valid for the service.
  let out = "";
  const answers = ["0000000"];
  const io: SetupIo = {
    readLine: async () => answers.shift() ?? "",
    write: (t) => void (out += t),
    isElevated: () => true,
    clock: systemClock,
  };
  expect(await runSetup(["init", "--config", configPath], io)).toBe(0);
  expect(await runSetup(["create-admin", "--config", configPath, "--name", "Lab Owner"], io)).toBe(0);
  const code = /One-time code for account \d+: (\S+)/.exec(out)?.[1];
  expect(code).toBeDefined();
  const engineKey = readFileSync(join(secrets, "engine-api-key"), "utf8").trim();
  const studentIdKey = readFileSync(join(secrets, STUDENT_ID_KEY_FILE), "utf8").trim();

  const logged = spyOn(console, "log").mockImplementation(() => {});
  cleanups.push(() => logged.mockRestore());
  const svc = await startService(configPath, { probe: createFakeProbe().probe });
  let stopped = false;
  cleanups.push(() => void (stopped || svc.stop()));
  expect(svc.hostname).toBe("127.0.0.1");
  expect(svc.port).toBeGreaterThan(0);
  const base = `http://127.0.0.1:${svc.port}`;

  // The startup line names where the service listens and its version, and carries no secret.
  const lines = logged.mock.calls.map((c) => String(c[0]));
  const started = lines.map((l) => JSON.parse(l)).find((l) => l.event === "service.started");
  expect(started).toMatchObject({ host: "127.0.0.1", port: svc.port, version: expect.any(String) });
  for (const secret of [engineKey, studentIdKey, code!, "0000000"]) expect(lines.join("\n")).not.toContain(secret);

  const enroll = await fetch(`${base}/api/device/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ student_id: "0000000", code, device_name: "Owner laptop", platform: "windows" }),
  });
  expect(enroll.status).toBe(201);
  const { device_key: key, user } = (await enroll.json()) as { device_key: string; user: { role: string } };
  expect(user.role).toBe("admin");
  const auth = { authorization: `Bearer ${key}` };

  const models = await fetch(`${base}/v1/models`, { headers: auth });
  expect(models.status).toBe(200);
  expect(await models.json()).toMatchObject({ data: [{ id: "irl", limits: { context: 262144, output: 32768 } }] });

  const chat = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ model: "irl", stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  expect(chat.status).toBe(200);
  const streamed = await chat.text();
  expect(streamed).toContain("hello from the fake");
  expect(streamed).toContain("data: [DONE]");
  // Upstream gets the engine key and the configured model, never the device key.
  expect(engine.received).toHaveLength(1);
  expect(engine.received[0]!.headers.authorization).toBe(`Bearer ${engineKey}`);
  expect(JSON.stringify(engine.received[0]!.headers)).not.toContain(key);
  expect(engine.received[0]!.body).toMatchObject({ model: "fake-upstream-model" });

  const status = await (await fetch(`${base}/api/client/status`, { headers: auth })).json();
  expect(status).toMatchObject({ machine: { state: "held", held_by_you: true } });

  const release = await fetch(`${base}/api/client/release`, { method: "POST", headers: auth });
  expect(await release.json()).toEqual({ released: true });
  expect(await (await fetch(`${base}/api/client/status`, { headers: auth })).json()).toMatchObject({ machine: { state: "free" } });

  const usage = (await (await fetch(`${base}/api/client/usage`, { headers: auth })).json()) as { requests: unknown[] };
  expect(usage.requests).toHaveLength(1);
  expect(usage.requests[0]).toMatchObject({ outcome: "ok", stream: true, prompt_tokens: 11, completion_tokens: 7 });

  const verify = await (await fetch(`${base}/api/admin/audit/verify`, { headers: auth })).json();
  expect(verify).toMatchObject({ ok: true });
  // The chain is not just valid but holds this run's actions, in order.
  const audit = (await (await fetch(`${base}/api/admin/audit?limit=100`, { headers: auth })).json()) as { entries: Array<{ action: string }> };
  const actions = audit.entries.map((e) => e.action);
  expect(actions).toEqual(["user.created", "setup.admin_created", "setup.code_issued", "device.enrolled"]);
  expect(verify).toEqual({ ok: true, checked: actions.length });

  svc.stop();
  stopped = true;
  await expect(fetch(`${base}/healthz`)).rejects.toThrow();
});
