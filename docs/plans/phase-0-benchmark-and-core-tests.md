# Phase 0: Scaffold, Test Toolkit and Workstation Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, reviewed by a fresh reviewer and committed once, at its end.

> **Engine change (2026-12-08):** Basalt replaced Strata (ARCHITECTURE.md D-55). This plan is the record of the toolkit and of the session held for Strata. Task 8 is not run again as written: the Basalt session needs its own procedure, and the toolkit changes it needs are listed in `docs/plans/phase-1-progress.md`, "Engine change".

> **Status (2026-12-24):** Carried out. The code tasks (1 to 5 and 16) were committed on 2026-11-29. The workstation session (Task 8) was held on 2026-11-30 with Strata v0.2.23, and its close-out (Task 18) followed the same day. The step boxes below were never ticked. The results are in `docs/results/workstation-session.md` and `docs/results/latency-baseline.md`. Part F (the page file read offline) has not been run, and neither has V-18 (Task 15). V-02 was inconclusive in the session and passed on Basalt on 2026-12-11 (`docs/results/phase-2-acceptance.md`). The model named here was replaced by Muse Glimmer 1.5 on 2026-12-23, with other limits (`docs/results/release-0.6.0-install.md`). In the code, `bench/src/strata/client.ts` is now `bench/src/engine/client.ts`, and the default key variable is `ENGINE_API_KEY`. `docs/BENCHMARK_PROTOCOL.md`, `docs/TERMINAL_TELEMETRY_FIELDS.md` and `docs/MODELS.md` are files of the Strata project, not of this repository. The present design and the state of each test are in `ARCHITECTURE.md`, sections 7 and 16.

**Goal:** Build the repository scaffold and an offline test toolkit that need no workstation. Then define the one workstation session, held before Phase 1's acceptance, in which the owner:
- runs V-02, V-03, V-04, and V-15 for Strata alone;
- measures a time-to-first-token baseline for later optimization;
- records the model's limits.

**Architecture:** The plan has two kinds of task. Code tasks (1 to 5, then 16) build a probe toolkit in `bench/`, test-first, against a fake OpenAI-compatible model server, so they run on any developer machine. When Task 16 is committed, Phase 0's result in section 19 is reached and building continues straight into Phase 1. The session task (Task 8) is one sitting at the workstation, done at the owner's convenience. It ends with a results file and a latency baseline under `docs/results/`, and the first part of the privacy report under `docs/security/`. Task 18 carries the session's consequences into ARCHITECTURE.md. No code task waits on the workstation (D-49).

**Tech Stack:** TypeScript (strict), Bun (runtime, `bun test`), Zod. On the workstation, reached remotely through RustDesk or SSH: Strata (terminal installation), Windows Task Scheduler and PowerShell. The offline page-file check, deferred until someone is at the machine, needs a live Linux USB system.

**Spec:** `ARCHITECTURE.md`, above all sections 2, 7.1 to 7.3, 11.3, 12.6, 13.1, 16 and 19, plus D-49. Also `WORKFLOW.md` and `README.md`.

**Status labels in this plan.** Statements taken from the spec keep the spec's IDs. Where the spec is silent, this plan decides, and labels the decision **Assumption P0-nn**. All such decisions are listed under "Assumptions" at the end. Under D-46 they are Proposed defaults.

**Task numbers are stable.** Tasks were withdrawn, moved or merged when the owner chose the model directly (D-49, which supersedes D-22 and D-31). They keep their numbers, each with one line saying why, so references from commits and other plans stay valid.

## Global Constraints

- No benchmark and no gate. The owner has chosen the model from direct experience. "No benchmark decides the choice, and no test gates the build" (section 7.3, D-49). No coding waits for the workstation session.
- The model is Qwen3.8-Flash-Next at IQ3_S quantization, chosen by the owner (D-49). The owner measured generation at about 100 to 120 tokens per second. The exact model file identifier is recorded at the workstation session.
- Build order: Tasks 1, 2, 3, 4, 5, then 16, then Phase 1. Task 8 (the session) is done "at the owner's convenience and before phase 1's acceptance" (section 16). Task 18 follows the session.
- Workstation (section 2): Windows 11 Pro, RTX 5090 with 32 GB of video memory, 64 GB of system memory. At this stage the owner is the only user and reaches the workstation directly. BitLocker is off (D-36), so the system volume can be read from another operating system.
- Strata settings to apply and verify (section 7.1):
  - listen `127.0.0.1:8080`
  - API key set and known only to the caller
  - `parallel` 1
  - `api_monitor` off
  - conversation spill and session files not enabled
  - `--offline` on
  - `STRATA_UPDATE_CHECK` `0`
  - tunnels, web search and MCP servers not configured
  - version pinned, with the installer's checksum recorded
  - the desktop application must not serve a model at the same time
- The session records "the model's name, its context size and its output limit" (section 7.3).
- Records only (D-07): no prompt, reply, file content, file name or repository name is ever logged by the toolkit, written to disk by it, or put in a results file. Probes hold content in memory only.
- Results and security reports never contain prompts, markers, the marker seed, credentials, personal names, emails, home directory paths, account names, real hostnames or internal addresses. User-profile paths are written as `%USERPROFILE%\...` (section 12.6: "The reports contain no real student IDs, names or prompts.")
- The repository is private (it has been public since 2026-12-24). The security reports are written to be published later (D-47), so the rule above still holds for them. No attribution lines in commits, PRs or files, and no mention of any AI tool as an author.
- Dependencies. WORKFLOW forbids adding any during a task, so this is the complete list for Phase 0:
  - `zod` (runtime, `shared/`): the schemas shared by the service and the plugin (section 14).
  - `typescript` (dev, root): `tsc --noEmit` type checking, because Bun does not type-check.
  - `@types/bun` (dev, root): types for Bun's APIs and `bun:test`.
  - Exact versions were pinned in Task 1.
  - Everything else uses Bun or Node built-ins: `Bun.serve`, `fetch`, `node:util` `parseArgs`, `node:crypto`, `node:fs`, `node:os`.
- Tests are offline and deterministic: the fake model server on `127.0.0.1` port 0, `FakeClock`, and temporary directories created and removed per test. No test reaches Strata, OpenCode or the network.
- Scaffold shared with Phase 1: a private root `package.json` with Bun workspaces `shared`, `service`, `bench` and `plugin`, and a root `tsconfig.base.json` that each workspace extends. Package names are `@irl/shared`, `@irl/service`, `@irl/bench` and `@irl/plugin` (Assumption P0-14). Tests live in `<workspace>/test/*.test.ts`.
- Per WORKFLOW:
  - build test-first, with one fresh reviewer per round (model opus, effort xhigh)
  - run the full suite once before the commit
  - make exactly one commit per task
  - no stash, checkout, reset, clean or rebase
  - never edit a spec

## Review Focus

1. **SSE framing from a real engine.** An event split across two network reads, several events in one read, `\r\n` line endings, `: keep-alive` comment lines, and a stream that ends without `data: [DONE]` (engine killed). Expected: the measurement completes with `completed: false` instead of throwing or hanging. Tests: Task 3, `sse.test.ts` and `stream.test.ts`.
2. **Content leaking into records.** A marker string in a prompt, in a reply, and in an upstream error body. Expected: it appears in no `ProxyRecord`, no probe or marker result, no console line and no thrown error message. Tests: Task 3 (proxy), Task 4 (client errors), Task 16 (marker results).
3. **The client going away mid-reply.** A caller disconnects in the middle of a streamed reply. Expected: the upstream request is aborted, so Strata stops generating. Phase 1's gateway depends on the same behaviour (section 7.2). Tests: Task 3 `proxy.test.ts`. The behaviour is also measured on the real engine by V-04 in Task 8.
4. **Directory junctions, locked files and very large files.** Examples: `C:\Documents and Settings` and similar junctions; files such as `pagefile.sys` that cannot be opened while Windows runs; a page file tens of gigabytes long when read offline. Expected: the scanner never follows links, never stops on an unreadable file (it counts the file as skipped), and reads large files in fixed-size chunks without loading them whole. Tests: Task 16 `scan.test.ts`, with a fake file system.
5. **Upstream not ready or misconfigured.** Strata still loading (503), the wrong API key (401), or a non-JSON body. Expected: the probe exits with code 2 and a message that names the HTTP status and, where present, the `error.code`, never the body text. Tests: Task 4 `client.test.ts`.

---

## Execution order

| # | Task | Status | Needs |
|---|---|---|---|
| 1 | Repository scaffold and shared schemas | Code | - |
| 2 | Fake model server | Code | 1 |
| 3 | Stream measurement and recording proxy | Code | 2 |
| 4 | Strata client, usage and cancel probes, CLI | Code | 3 |
| 5 | Long-conversation probes: latency baseline and alternation | Code | 4 |
| 6 | Benchmark task runner | Withdrawn | - |
| 7 | Gate summary and stability session | Withdrawn | - |
| 8 | Workstation session: preparation, model limits, V-02, V-03, V-04, latency baseline, V-15 | Session | 4, 5, 16; before Phase 1's acceptance |
| 9 | V-10 model benchmark and gate | Withdrawn | - |
| 10 | Runtime stand-in for V-13 | Withdrawn | - |
| 11 | V-13 week and V-14 precursor | Withdrawn | - |
| 12 | V-02 | Merged into 8 | - |
| 13 | V-03 and V-04 | Merged into 8 | - |
| 14 | V-05 | Moved to Phase 3 | - |
| 15 | V-18 | Moved to after Phase 2 | Phase 2; Task 5 |
| 16 | Marker probe and disk scanner for V-15 | Code | 5 |
| 17 | V-15 | Merged into 8 | - |
| 18 | Session close-out | Session | 8 |

Task 5 is in Phase 0 by the owner's decision. Its latency probe gives a baseline to optimize against, and its alternation probe is ready for V-18. Phase 0's result, as section 19 states it, is reached when Task 16 is committed: "The toolkit exists, and building continues straight into phase 1." Tasks 8 and 18 then run alongside Phase 1.

## How the session tasks follow WORKFLOW

Each session task is one WORKFLOW task. The owner carries out the procedure. A worker may prepare the results file from the owner's notes and from the JSON that the toolkit writes. "Test-first" does not apply, but the review does. A fresh reviewer:

- checks each result against its quoted pass criterion;
- checks that every value was observed rather than assumed;
- applies WORKFLOW checks 2, 3 and 7 (privacy, the spec's exact values, no private paths or credentials).

The task ends with one commit that holds its results, data and report files.

Any command result that contradicts this plan or the spec stops that part of the session. The owner records the observation and decides. Nobody works around it silently.

## Results file template

Task 8 creates `docs/results/workstation-session.md`. It has a header block, then one section per test, each in the order shown:

```markdown
# Workstation session

- **Date run:** YYYY-MM-DD
- **Versions:** Strata vX, Bun vZ, NVIDIA driver N, Windows build B
- **Model:** Qwen3.8-Flash-Next, IQ3_S (file <exact identifier>), context <n> tokens, output limit <n> tokens
- **Procedure:** docs/plans/phase-0-benchmark-and-core-tests.md, Task 8

## <Test ID>: <test name>
- **Verdict:** Pass | Fail | Inconclusive
- **Criterion:** <quoted verbatim from ARCHITECTURE.md section 16, plus any Assumption P0-nn that makes it measurable>
- **Observations:** <tables of measured values; data files linked from docs/results/data/>
- **Deviations:** <every step that differed from the procedure, and why>
- **Consequences for ARCHITECTURE.md:** <proposed edits, each naming the section and the ID; the owner decides them in Task 18>
```

The latency baseline has its own file, `docs/results/latency-baseline.md`, laid out as Task 8 Step 15b describes. It carries no verdict. The V-15 part is also written up as the first section of the privacy report, `docs/security/privacy-verification.md`, in the form section 12.6 sets: what was tried, what was found, how severe it is, and what was changed.

---

## File Structure

```
package.json                     root, private, workspaces, scripts
tsconfig.base.json               strict compiler options shared by every workspace
bun.lock                         generated, committed
.github/workflows/ci.yml         typecheck, test and audit on Ubuntu and Windows
shared/                          @irl/shared
  src/openai.ts                  chat completion request, response, chunk, usage, timings
  src/errors.ts                  the error envelope and codes of section 7.2
  src/index.ts                   re-exports
service/, plugin/                package.json and tsconfig.json only; later phases fill them
bench/                           @irl/bench
  src/cli.ts                     command dispatcher and common options
  src/commands/*.ts              one file per CLI command: usage, cancel, fake, latency, alternate, markers, scan
  src/fake/server.ts             fake OpenAI-compatible model server
  src/measure/clock.ts           Clock, systemClock, FakeClock
  src/measure/sse.ts             SSE event parser
  src/measure/stream.ts          time-to-first-token, gaps, usage, timings from a stream
  src/measure/proxy.ts           recording pass-through proxy, counts and timings only
  src/strata/client.ts           minimal client for Strata (or any compatible server)
  src/probes/usage.ts            V-03
  src/probes/cancel.ts           V-04
  src/probes/conversation.ts     deterministic long conversations and calibration (Task 5)
  src/probes/latency.ts          latency baseline at 30,000 tokens (Task 5; a measurement, not a gate)
  src/probes/alternate.ts        V-18 probe (Task 5; run after Phase 2 by Task 15)
  src/markers/markers.ts         V-15 marker derivation and sending
  src/markers/scan.ts            V-15 disk scanner and path sanitizer
  test/                          one test file per module
docs/results/                    workstation-session.md, latency-baseline.md; data/ for JSON
docs/security/                   privacy-verification.md (section 12.6)
```

---

### Task 1: Repository scaffold and shared schemas (code)

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `bun.lock` (generated), `.github/workflows/ci.yml`
- Create: `shared/package.json`, `shared/tsconfig.json`, `shared/src/openai.ts`, `shared/src/errors.ts`, `shared/src/index.ts`
- Create: `service/package.json`, `service/tsconfig.json`, `plugin/package.json`, `plugin/tsconfig.json`, `bench/package.json`, `bench/tsconfig.json`
- Test: `shared/test/openai.test.ts`, `shared/test/errors.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces (each schema is exported as a Zod value and a type of the same name, `export type X = z.infer<typeof X>`):
  - `Usage`: `{ prompt_tokens: number; completion_tokens: number; total_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }`
  - `Timings` (Strata's llama.cpp names, all optional numbers): `prompt_n`, `prompt_ms`, `predicted_n`, `predicted_ms`, `predicted_per_second`, `cache_n`
  - `ChatMessage`: `{ role: "system" | "user" | "assistant"; content: string }`
  - `ChatCompletionRequest`: `{ model: string; messages: ChatMessage[] (min 1); stream?: boolean; stream_options?: { include_usage: boolean }; max_tokens?: number (int > 0); temperature?: number (0..2) }`. Phase 1 may extend it; Phase 0 only sends these fields.
  - `ChatCompletionChunk`: `{ id?: string; choices: { index: number; delta: { role?: string; content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: unknown[] }; finish_reason?: string | null }[]; usage?: Usage | null; timings?: Timings }`
  - `ChatCompletion`: `{ choices: { index: number; message: { role: string; content: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: unknown[] }; finish_reason: string | null }[]; usage?: Usage; timings?: Timings }`
  - `ErrorCode = z.enum(["machine_busy", "turn_ended", "model_unavailable", "account_disabled", "client_too_old"])`
  - `ErrorEnvelope`: `{ error: { code: ErrorCode; message: string; details?: Record<string, unknown> } }`
  - Root scripts: `typecheck` (`bun run --filter '*' typecheck`), `test` (`bun test`), `bench` (`bun bench/src/cli.ts`).

- [ ] **Step 1: Pin the toolchain.** Install the Bun release current today on the developer machine. Record it as `"packageManager": "bun@<version>"` in the root `package.json`. The same version is installed on the workstation in Task 8.

- [ ] **Step 2: Write the failing schema tests**

```ts
// shared/test/openai.test.ts
test("parses Strata's final streamed chunk with usage and timings", () => {
  const c = ChatCompletionChunk.parse({ id: "x", object: "chat.completion.chunk", choices: [],
    usage: { prompt_tokens: 30012, completion_tokens: 118, total_tokens: 30130, prompt_tokens_details: { cached_tokens: 0 } },
    timings: { prompt_n: 30012, prompt_ms: 4210.5, predicted_n: 118, predicted_ms: 1503.2, predicted_per_second: 78.5, cache_n: 0 } });
  expect(c.usage?.prompt_tokens).toBe(30012);
  expect(c.timings?.predicted_n).toBe(118);
});
test("accepts reasoning under either field name", () => {
  expect(ChatCompletionChunk.parse({ choices: [{ index: 0, delta: { reasoning_content: "a" } }] }).choices[0]!.delta.reasoning_content).toBe("a");
  expect(ChatCompletionChunk.parse({ choices: [{ index: 0, delta: { reasoning: "b" } }] }).choices[0]!.delta.reasoning).toBe("b");
});
test("rejects a non-numeric token count", () => {
  expect(() => Usage.parse({ prompt_tokens: "12", completion_tokens: 1 })).toThrow();
});
test("request requires at least one message and a model", () => {
  expect(() => ChatCompletionRequest.parse({ model: "m", messages: [] })).toThrow();
  expect(() => ChatCompletionRequest.parse({ model: "", messages: [{ role: "user", content: "x" }] })).toThrow();
});

// shared/test/errors.test.ts
test("parses the section 7.2 example exactly", () => {
  const e = ErrorEnvelope.parse({ error: { code: "machine_busy",
    message: "The machine is in use until 3:00 PM. You are 1st in line.",
    details: { free_at: "2026-12-01T21:00:00Z", queue_position: 1 } } });
  expect(e.error.details?.queue_position).toBe(1);
});
test("lists exactly the five codes of section 7.2", () => {
  expect(ErrorCode.options).toEqual(["machine_busy", "turn_ended", "model_unavailable", "account_disabled", "client_too_old"]);
  expect(() => ErrorEnvelope.parse({ error: { code: "busy", message: "x" } })).toThrow();
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `bun test shared`
Expected: FAIL, the modules do not exist.

- [ ] **Step 4: Create the scaffold.** Root `package.json`: `"name": "irl-agent"`, `"private": true`, `"type": "module"`, `"workspaces": ["shared", "service", "bench", "plugin"]`, the three scripts above, dev dependencies `typescript` and `@types/bun` at exact versions. `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`, `noEmit`, `skipLibCheck`, `target` and `module` `ESNext`, `moduleResolution` `bundler`, `types: ["bun"]`. Each workspace: `package.json` (`"private": true`, `"type": "module"`, `"version": "0.0.0"`) and `tsconfig.json` that extends `../tsconfig.base.json` with `"include": ["src", "test"]`. Only `shared` gets a `typecheck` script (`tsc -p .`) now; `bench` gets its own in Task 2; `service` and `plugin` get theirs in later phases. `shared` depends on `zod` at an exact version.

- [ ] **Step 5: Implement the schemas** in `shared/src/openai.ts` and `shared/src/errors.ts` with the shapes in Interfaces, and re-export both from `shared/src/index.ts`. Use plain `z.object`, which drops unknown keys.

- [ ] **Step 6: Add CI.** `.github/workflows/ci.yml` runs on push and pull request, on `ubuntu-latest` and `windows-latest`: checkout, set up Bun at the `packageManager` version, `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, `bun audit` (section 12.4: scan for known advisories on every build). Pin `actions/checkout` and `oven-sh/setup-bun` by full commit SHA. Look the SHAs up on each action's releases page and put the release tag in a comment beside each one. Before relying on it, run `bun audit --help` with the pinned Bun. If the command does not exist, stop and report it to the owner. Do not drop the step.

- [ ] **Step 7: Run tests and typecheck to verify they pass**

Run: `bun install && bun test shared && bun run typecheck`
Expected: all tests PASS; `tsc` exits 0.

- [ ] **Step 8: Review and commit.** Run the WORKFLOW review rounds, then the full suite (`bun test`), check `git status` for strays, and make one commit: `git add package.json tsconfig.base.json bun.lock .github shared service plugin bench && git commit -m "Add workspace scaffold, shared chat and error schemas, and CI"`.

---

### Task 2: Fake model server (code)

**Files:**
- Create: `bench/src/fake/server.ts`
- Modify: `bench/package.json` (dependency `"@irl/shared": "workspace:*"`, script `"typecheck": "tsc -p ."`)
- Test: `bench/test/fake-server.test.ts`

**Interfaces:**
- Consumes: `ChatCompletionRequest`, `ChatCompletionChunk`, `ChatCompletion`, `Usage`, `Timings` from `@irl/shared`.
- Produces:
  - `type IncomingChatRequest = { model: string; messages: unknown[]; stream?: boolean; stream_options?: { include_usage?: boolean }; tools?: { function?: { name?: string; parameters?: unknown } }[] }`. This is a lenient schema, so that OpenCode's real requests are accepted.
  - `type FakeReply = { kind: "text"; content: string; reasoning?: string; promptTokens?: number; cachedTokens?: number; chunkCount?: number; chunkDelayMs?: number; finishReason?: "stop" | "length" } | { kind: "toolCall"; name: string; arguments: string } | { kind: "error"; status: number; body: unknown } | { kind: "stall"; chunksBeforeStall: number }`
  - `type FakeScript = (req: IncomingChatRequest, index: number) => FakeReply`
  - `interface FakeServerOptions { script: FakeScript; apiKey?: string; usageWithoutIncludeOption?: boolean; simulateNoCancel?: boolean; port?: number }`
  - `interface FakeServer { url: string; requestCount(): number; requests(): IncomingChatRequest[]; active(): number; abortedCount(): number; chunksSentAfterAbort(): number; stop(): Promise<void> }`
  - `function startFakeModelServer(opts: FakeServerOptions): Promise<FakeServer>`
  - `function approxPromptTokens(req: IncomingChatRequest): number`: `ceil(total characters of all string message contents / 4)`. Used when a reply sets no `promptTokens`.
  - Endpoints: `POST /v1/chat/completions`, `GET /v1/models` (`{ object: "list", data: [{ id: "fake-model", object: "model" }] }`), `GET /v1/telemetry` (`{ work: { active } }`, the field Strata documents in `docs/TERMINAL_TELEMETRY_FIELDS.md`), `GET /health` (`{ status: "ok" }`).

- [ ] **Step 1: Write the failing tests** (each test starts a server on port 0 and stops it in `afterEach`)

```ts
test("plain reply carries content, usage and timings", async () => {
  // script: () => ({ kind: "text", content: "1 2 3" })
  // POST without stream → json.choices[0].message.content === "1 2 3";
  // json.usage.prompt_tokens === approxPromptTokens(body); typeof json.timings.predicted_n === "number"
});
test("streamed reply: reasoning before content, usage last when include_usage is set", async () => {
  // reasoning "think", content "hello world", chunkCount 4
  // concatenated delta.reasoning_content === "think"; concatenated delta.content === "hello world";
  // the first reasoning delta precedes the first content delta; the last data line is "[DONE]";
  // the data line before it has choices: [] and usage.completion_tokens > 0
});
test("streamed reply omits usage without include_usage unless usageWithoutIncludeOption", async () => {});
test("tool call streams name and arguments and ends with finish_reason tool_calls", async () => {});
test("error reply returns the scripted status and body unchanged", async () => {
  // { kind: "error", status: 429, body: { error: { code: "machine_busy", message: "m" } } } → res.status === 429, body deep-equals
});
test("rejects a request without the configured bearer key with 401", async () => {});
test("client abort stops emission and clears active", async () => {
  // content of 4000 chars, chunkCount 1000, chunkDelayMs 2; read 3 chunks, abort the fetch
  // within 2 s (poll every 20 ms): active() === 0, abortedCount() === 1, chunksSentAfterAbort() <= 1
});
test("telemetry reports one active request during a stall", async () => {
  // { kind: "stall", chunksBeforeStall: 1 } → GET /v1/telemetry → work.active === 1; abort → 0
});
test("simulateNoCancel keeps active at 1 after the client aborts", async () => {});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/fake-server.test.ts`
Expected: FAIL, the module does not exist.

- [ ] **Step 3: Implement `startFakeModelServer`** with `Bun.serve({ hostname: "127.0.0.1", port: opts.port ?? 0 })`. Stream with a `ReadableStream` that writes `data: <json>\n\n` events and stops on `request.signal` abort. Split text into `chunkCount` (default 4) near-equal pieces with `Bun.sleep(chunkDelayMs ?? 0)` between them. `timings` values: `prompt_n = promptTokens - cachedTokens`, `cache_n = cachedTokens ?? 0`, `predicted_n = number of content and reasoning chunks`, `prompt_ms` and `predicted_ms` derived from elapsed time. Requests are kept in memory only, for assertions.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench/test/fake-server.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add fake OpenAI-compatible model server for offline tests"`.

---

### Task 3: Stream measurement and recording proxy (code)

**Files:**
- Create: `bench/src/measure/clock.ts`, `bench/src/measure/sse.ts`, `bench/src/measure/stream.ts`, `bench/src/measure/proxy.ts`
- Test: `bench/test/sse.test.ts`, `bench/test/stream.test.ts`, `bench/test/proxy.test.ts`

**Interfaces:**
- Consumes: `FakeServer` (tests), `Usage`, `Timings`, `ChatCompletionChunk`.
- Produces:
  - `interface Clock { now(): number }` (monotonic milliseconds); `const systemClock: Clock` (`performance.now`); `class FakeClock implements Clock { constructor(startMs?: number); now(): number; advance(ms: number): void }`
  - `function parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ data: string }>`
  - `interface StreamMeasurement { ttftMs: number | null; firstAnswerMs: number | null; totalMs: number; maxGapMs: number | null; usage: Usage | null; timings: Timings | null; finishReason: string | null; completed: boolean; answer?: string }`
  - `function measureChatStream(body: ReadableStream<Uint8Array>, clock: Clock, dispatchedAtMs: number, opts?: { collectAnswer?: boolean }): Promise<StreamMeasurement>`
  - `function deriveRates(usage: Usage | null, timings: Timings | null): { promptTps: number | null; decodeTps: number | null; cachedTokens: number | null }`
  - `interface ProxyRecord { status: number; stream: boolean; ttftS: number | null; totalS: number; maxGapS: number | null; promptTokens: number | null; cachedTokens: number | null; completionTokens: number | null; promptTps: number | null; decodeTps: number | null; finishReason: string | null; completed: boolean; clientAborted: boolean; usageInjected: boolean }`
  - `function startRecordingProxy(opts: { upstream: string; apiKey: string | null; clock: Clock; onRecord: (r: ProxyRecord) => void; port?: number }): Promise<{ url: string; stop(): Promise<void> }>`

Definitions taken from Strata's `docs/BENCHMARK_PROTOCOL.md` (verified 2026-11-29). TTFT is measured from dispatch to the first nonempty reasoning, answer or tool-call delta; role-only chunks, empty deltas and comments do not count. First-answer time is the first nonempty `content` or tool-call delta. `promptTps = timings.prompt_n / (timings.prompt_ms / 1000)` and `decodeTps = timings.predicted_n / (timings.predicted_ms / 1000)`, each `null` when a count or a duration is 0. `cachedTokens = usage.prompt_tokens_details.cached_tokens ?? timings.cache_n ?? null`. Strata's streamed answer "ends with a chunk that carries `usage` and `timings`".

- [ ] **Step 1: Write the failing tests**

```ts
// sse.test.ts: feed a hand-built ReadableStream
test("joins an event split across reads", async () => { /* "da" | "ta: {\"a\":1}\n\n" → [{ data: "{\"a\":1}" }] */ });
test("yields two events from one read and accepts CRLF", async () => {});
test("ignores comment lines", async () => { /* ": keep-alive\n\n" → [] */ });
test("discards an unterminated trailing event", async () => {});

// stream.test.ts: FakeClock advanced between enqueues
test("ttft ignores role-only chunks and counts reasoning; first answer counts content", async () => {
  // dispatch at 0; role chunk at 100; reasoning at 500; content at 900; usage chunk at 950; [DONE] at 960
  // → ttftMs 500, firstAnswerMs 900, maxGapMs 400, completed true, usage.prompt_tokens as sent
});
test("stream ending without [DONE] gives completed false and does not throw", async () => {});
test("answer is collected only when asked", async () => {});
test("deriveRates follows the protocol formulas", () => {
  const r = deriveRates({ prompt_tokens: 30012, completion_tokens: 118 },
    { prompt_n: 30012, prompt_ms: 4210.5, predicted_n: 118, predicted_ms: 1503.2, cache_n: 0 });
  expect(r.promptTps).toBeCloseTo(7127.9, 0); expect(r.decodeTps).toBeCloseTo(78.5, 0); expect(r.cachedTokens).toBe(0);
  expect(deriveRates(null, { prompt_n: 0, prompt_ms: 10 }).promptTps).toBeNull();
});

// proxy.test.ts: fake upstream with apiKey "up-key"; proxy apiKey "up-key"; client sends "Bearer anything"
test("forwards the stream unchanged and emits one record", async () => {
  // concatenated content through the proxy === scripted content; exactly one record; completed true; status 200
});
test("injects include_usage when the client omits it and says so", async () => {
  // fake.requests()[0].stream_options?.include_usage === true; record.usageInjected === true
});
test("replaces the client's key with the upstream key and the model with the upstream model id", async () => {
  // fake.requests()[0].model === "fake-model" although the client sent "anything"
});
test("client abort aborts the upstream request", async () => {
  // long reply; abort after 2 chunks → within 2 s fake.abortedCount() === 1; record.clientAborted === true
});
test("records contain no content", async () => {
  const marker = "IRLMARK-PRIVACY-7f3a";
  // marker in the prompt and in the reply, and in a second request whose upstream error body echoes it
  expect(JSON.stringify(records)).not.toContain(marker);
});
test("upstream 503 is forwarded with its body and recorded", async () => {});
test("paths other than chat completions and models return 404 without an upstream call", async () => {});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/sse.test.ts bench/test/stream.test.ts bench/test/proxy.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `clock.ts`, `sse.ts` (a line buffer over `TextDecoderStream`), `stream.ts`, and `proxy.ts`. The proxy uses `Bun.serve` on `127.0.0.1`. On start it reads the upstream model id from `GET /v1/models` (first `data[].id`). It parses the request body as JSON only to set `model`, to read `stream`, and to add `stream_options.include_usage` when `stream` is true and the option is absent. It sends `Authorization: Bearer <apiKey>` upstream, or no header when `apiKey` is null. It tees the upstream body: one branch goes to the client, the other to `measureChatStream`. It links `request.signal` to the upstream `AbortController`. Non-stream replies are measured from the parsed JSON. Records are passed to `onRecord` and never written to disk.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench/test/sse.test.ts bench/test/stream.test.ts bench/test/proxy.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add SSE stream measurement and a recording proxy that keeps no content"`.

---

### Task 4: Strata client, usage and cancel probes, CLI (code)

**Files:**
- Create: `bench/src/strata/client.ts`, `bench/src/probes/usage.ts`, `bench/src/probes/cancel.ts`, `bench/src/cli.ts`, `bench/src/commands/usage.ts`, `bench/src/commands/cancel.ts`, `bench/src/commands/fake.ts`
- Test: `bench/test/client.test.ts`, `bench/test/probe-usage.test.ts`, `bench/test/probe-cancel.test.ts`, `bench/test/cli.test.ts`

**Interfaces:**
- Consumes: `Clock`, `FakeClock`, `measureChatStream` (Task 3); `startFakeModelServer` (Task 2); `ChatCompletionRequest`, `ErrorEnvelope`.
- Produces:
  - `interface StrataClient { baseUrl: string; chat(req: ChatCompletionRequest, signal?: AbortSignal): Promise<Response>; modelId(): Promise<string>; activeRequests(): Promise<number>; health(): Promise<boolean> }`. `chat` throws `UpstreamError` on a non-2xx status. `activeRequests` reads `work.active` from `GET /v1/telemetry`.
  - `function createStrataClient(opts: { baseUrl: string; apiKey: string | null; fetch?: typeof fetch }): StrataClient`
  - `class UpstreamError extends Error { status: number; code: string | null }`. The message is `upstream returned HTTP <status>` plus ` (<code>)` when the body parses as an `ErrorEnvelope`. Body text never appears in it.
  - `type FieldPresence = { usage: boolean; timings: boolean; promptTokens: number | null; completionTokens: number | null }`
  - `interface UsageProbeResult { plain: FieldPresence; streamIncludeUsage: FieldPresence; streamNoOption: FieldPresence; reasoningField: "reasoning_content" | "reasoning" | null }`
  - `function probeUsage(client: StrataClient): Promise<UsageProbeResult>`
  - `interface CancelProbeResult { stream: boolean; activeDuring: number; stoppedAfterS: number | null; limitS: number; pass: boolean }`
  - `function probeCancel(client: StrataClient, clock: Clock, opts: { stream: boolean; abortAfterMs: number; limitS: number; pollMs: number; sleep: (ms: number) => Promise<void> }): Promise<CancelProbeResult>`
  - `interface CliIo { env: Record<string, string | undefined>; stdout(line: string): void; stderr(line: string): void; writeJson(path: string, value: unknown): Promise<void>; clock: Clock; sleep(ms: number): Promise<void> }`
  - `function main(argv: string[], io: CliIo): Promise<number>`. Exit codes: 0 means ran and passed (or no criterion), 1 means ran and the criterion failed, 2 means a usage or upstream error.
  - Common options for every probe command: `--base-url` (default `http://127.0.0.1:8080`), `--api-key-env` (default `STRATA_API_KEY`; the key is read from that variable and never accepted as an argument; unset means no key), `--out <path>` (optional JSON result).
  - Commands: `usage`; `cancel [--non-stream] [--limit-s 5] [--abort-after-ms 3000] [--runs 5]`; `fake [--port 8090] [--busy-status <n>]`.

Probe prompts are fixed and neutral. Usage: "Count from 1 to 20, separated by spaces." with `max_tokens` 256. Cancel: "Write the whole numbers from 1 to 5000, separated by spaces." with `max_tokens` 8192. The cancel probe sends the request, waits `abortAfterMs`, records `activeRequests()`, aborts, then polls `activeRequests()` every `pollMs` until it reads 0 or `limitS` passes. `pass = activeDuring >= 1 && stoppedAfterS !== null && stoppedAfterS <= limitS`. The default limit of 5 s is Assumption P0-09.

`fake --busy-status <n>` answers every chat request with status `n` and the section 7.2 example body: `{"error":{"code":"machine_busy","message":"The machine is in use until 3:00 PM. You are 1st in line.","details":{"free_at":"2026-12-01T21:00:00Z","queue_position":1}}}`. For each request it prints `request <count> -> <status>` and nothing else. Without `--busy-status` it replies "fake reply". It runs until interrupted.

- [ ] **Step 1: Write the failing tests**

```ts
test("client sends the bearer key only when one is configured", async () => {});
test("modelId returns the first id from /v1/models", async () => { /* "fake-model" */ });
test("UpstreamError names status and code but never the body text", async () => {
  // fake error 401 with body { error: { code: "account_disabled", message: "IRLMARK-BODY-1" } }
  // → err.status 401, err.code "account_disabled", err.message excludes "IRLMARK-BODY-1"
  // non-JSON 503 body "IRLMARK-BODY-2" → err.code null, message excludes it
});
test("usage probe reports usage only where the server sends it", async () => {
  // usageWithoutIncludeOption false → streamNoOption.usage false, streamIncludeUsage.usage true, plain.usage true
  // reasoning in reply → reasoningField "reasoning_content"
});
test("cancel probe passes when the server stops", async () => {
  // FakeClock; sleep advances the clock; long fake reply → pass true, stoppedAfterS <= 5, activeDuring 1
});
test("cancel probe fails when the server keeps generating", async () => {
  // simulateNoCancel → pass false, stoppedAfterS null
});
test("cli: usage writes JSON to --out and exits 0", async () => {});
test("cli: unknown command prints usage to stderr and exits 2", async () => {});
test("cli: upstream 401 exits 2 with the status in stderr", async () => {});
test("cli: --api-key is rejected as an option", async () => { /* exit 2; the key must come from the environment */ });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/client.test.ts bench/test/probe-usage.test.ts bench/test/probe-cancel.test.ts bench/test/cli.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the client, both probes, `cli.ts` with `node:util` `parseArgs` (`strict: true`), one module per command, and the `fake` command on top of `startFakeModelServer`. The `bench` script in the root `package.json` runs `cli.ts` with a real `CliIo`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench package.json && git commit -m "Add Strata client, usage and cancel probes, and the bench CLI"`.

---

### Task 5: Long-conversation probes: latency baseline and alternation (code)

This task builds two measurements. Neither is a gate (D-49).

- **The latency probe gives a baseline.** Time to first token is slow on the chosen model. The owner wants a number to optimize against, measured at the workstation session (Task 8, Part D2). It maps to no V item, since V-10 is withdrawn.
- **The alternation probe serves V-18.** It is built now and run after Phase 2 (Task 15).

`--limit-s` and `pass` express a target the owner optimizes towards. They decide nothing about the model or the build.

**Files:**
- Create: `bench/src/probes/conversation.ts`, `bench/src/probes/latency.ts`, `bench/src/probes/alternate.ts`, `bench/src/commands/latency.ts`, `bench/src/commands/alternate.ts`
- Modify: `bench/src/cli.ts` (register the two commands)
- Test: `bench/test/conversation.test.ts`, `bench/test/latency.test.ts`, `bench/test/alternate.test.ts`

**Interfaces:**
- Consumes: `StrataClient`, `measureChatStream`, `Clock`, `ChatMessage`.
- Produces:
  - `function buildConversation(opts: { seed: number; nonce: string; codeWord: string; approxChars: number }): ChatMessage[]`
  - `function calibrateConversation(client: StrataClient, opts: { targetTokens: number; tolerance: number; maxRounds: number; seed: number }): Promise<{ charsPerToken: number; promptTokens: number }>`
  - `interface LatencyRun { promptTokens: number; cachedTokens: number | null; ttftS: number | null; firstAnswerS: number | null; valid: boolean }`
  - `interface LatencyResult { targetTokens: number; limitS: number; runs: LatencyRun[]; worstTtftS: number | null; pass: boolean }`
  - `function judgeLatency(runs: LatencyRun[], opts: { targetTokens: number; limitS: number }): LatencyResult`
  - `function probeLatency(client: StrataClient, clock: Clock, opts: { targetTokens: number; runs: number; limitS: number; tolerance: number; seed: number }): Promise<LatencyResult>`
  - `interface AlternateStep { conversation: "A" | "B"; kind: "first" | "same" | "switch"; promptTokens: number; cachedTokens: number | null; ttftS: number | null; correct: boolean | null }`
  - `interface AlternateResult { targetTokens: number; steps: AlternateStep[]; medianSameS: number | null; medianSwitchS: number | null; addedDelayS: number | null; allCorrect: boolean }`
  - `function summarizeAlternate(steps: AlternateStep[], targetTokens: number): AlternateResult`
  - `function probeAlternate(client: StrataClient, clock: Clock, opts: { targetTokens: number; switches: number; seed: number; maxTokens: number }): Promise<AlternateResult>`
  - Commands: `latency [--target-tokens 30000] [--runs 3] [--limit-s 10]`; `alternate [--target-tokens 30000] [--switches 6] [--max-tokens 4096]`.

Rules this task fixes (Assumptions P0-04 and P0-13). `buildConversation` is also consumed unchanged by Task 16, so its signature must not change.
- A conversation is a system message, `Session <nonce>. The code word for this conversation is <codeWord>. When asked, reply with the code word only.`, followed by alternating user and assistant turns of code-like filler from a seeded PRNG (mulberry32), and a final user turn. The nonce comes first, so no cached prefix can match a new conversation. Each run therefore reads its whole prompt (a cold start).
- Calibration sends the conversation with `max_tokens: 1` and a fresh nonce, reads `usage.prompt_tokens`, rescales `approxChars`, and repeats until it is within `tolerance` (default 0.02) or `maxRounds` (default 4) is reached. If it never converges, the probe fails with exit code 2.
- A latency run is valid when `promptTokens` is within the tolerance of the target and `cachedTokens` is `null` or at most 8 (Strata's boundary allowance in `docs/BENCHMARK_PROTOCOL.md`). `pass` is true when every run is valid and every `ttftS <= limitS`, which means the target was met. The default target of 10 s is section 7.3's former placeholder, kept only as a reference point. TTFT includes reasoning, as defined in Task 3. `worstTtftS`, together with each run's `ttftS` and `firstAnswerS`, is the baseline.
- Alternation runs: A first, A same, B first, B same, then `switches` rounds of (other conversation: switch, same conversation again: same). Each step appends `Step <k>. Reply with this conversation's code word only.` and then appends the reply to that conversation's history. `correct` is true when the answer contains its own code word and not the other one. It is `null` when no answer text arrived (for example, `finish_reason` "length"). `allCorrect` requires every `correct === true`. `addedDelayS = medianSwitchS - medianSameS`.

- [ ] **Step 1: Write the failing tests**

```ts
test("buildConversation is deterministic and starts with the nonce", () => {
  const a = buildConversation({ seed: 7, nonce: "N1", codeWord: "AMBER-4821", approxChars: 120000 });
  expect(buildConversation({ seed: 7, nonce: "N1", codeWord: "AMBER-4821", approxChars: 120000 })).toEqual(a);
  expect(a[0]!.content.startsWith("Session N1.")).toBe(true);
  const chars = a.reduce((n, m) => n + m.content.length, 0);
  expect(chars).toBeGreaterThanOrEqual(120000); expect(chars).toBeLessThanOrEqual(122000);
});
test("calibration converges within tolerance against the fake (4 chars per token)", async () => {
  // target 30000 → |promptTokens - 30000| <= 600, rounds <= 3
});
test("judgeLatency passes only when every run is valid and under the limit", () => {
  const ok = { promptTokens: 30100, cachedTokens: 0, ttftS: 6.2, firstAnswerS: 9, valid: true };
  expect(judgeLatency([ok, ok, ok], { targetTokens: 30000, limitS: 10 }).pass).toBe(true);
  expect(judgeLatency([ok, { ...ok, ttftS: 12.4 }, ok], { targetTokens: 30000, limitS: 10 }).pass).toBe(false);
  expect(judgeLatency([ok, { ...ok, valid: false }, ok], { targetTokens: 30000, limitS: 10 }).pass).toBe(false);
  expect(judgeLatency([ok, ok, ok], { targetTokens: 30000, limitS: 10 }).worstTtftS).toBe(6.2);
});
test("probeLatency marks a run invalid when the server reports cached tokens", async () => {
  // fake reply cachedTokens: 5000 → runs[i].valid === false
});
test("alternation sequence and correctness against an honest fake", async () => {
  // fake answers with the code word parsed from the request's system message
  // switches 2 → kinds ["first","same","first","same","switch","same","switch","same"]; allCorrect true
});
test("alternation detects a crossed answer", async () => { /* fake answers B's code word to A → allCorrect false */ });
test("summarizeAlternate computes medians and added delay", () => {
  // same ttfts [1, 1.2, 1.1], switch ttfts [4, 5] → medianSameS 1.1, medianSwitchS 4.5, addedDelayS 3.4
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/conversation.test.ts bench/test/latency.test.ts bench/test/alternate.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the three modules and the two commands. Conversations and answers stay in memory. Result JSON holds only the interface fields.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add 30,000-token latency baseline probe and two-session alternation probe"`.

---
### Task 6: Benchmark task runner (withdrawn)

Withdrawn. There is no model benchmark (D-49, V-10 withdrawn). Two parts of it had a second use in V-05 (Phase 3): `opencodeConfig`, which builds OpenCode's provider config for a test server, and the captured OpenCode event fixture. The Closing notes keep the OpenCode facts V-05 needs, so the Phase 3 plan can rebuild the config.

---

### Task 7: Gate summary and stability session (withdrawn)

Withdrawn. There is no gate to summarize and no benchmark leader to soak (D-49).

---

### Task 8: Workstation session (session)

This one sitting replaces Tasks 12, 13 and 17. It covers:
- preparation;
- the model's limits;
- V-02, V-03 and V-04;
- the latency baseline (Task 5's probe, a measurement for later optimization, not a V test);
- V-15 for Strata alone.

**The model.** The owner chose Qwen3.8-Flash-Next at IQ3_S quantization (D-49). The owner measured its generation at about 100 to 120 tokens per second. The session records the exact model file identifier. Strata's `docs/MODELS.md` says that with 64 GB of RAM every size of this model fits, "IQ3_S with little else open". System memory is therefore tight while it runs, which matters for the deferred Part F.

**Files:**
- Create: `docs/results/workstation-session.md`
- Create: `docs/results/latency-baseline.md`, `docs/results/data/latency-baseline.json`
- Create: `docs/results/data/session-v02-usage.json`, `docs/results/data/session-v03-usage.json`, `docs/results/data/session-v04-cancel-stream.json`, `docs/results/data/session-v04-cancel-plain.json`, `docs/results/data/session-v15-sent.json`
- Create: `docs/security/privacy-verification.md` (first section: Strata alone)
- Local only, never committed: `docs/results/data/session-v15-scan.json` and `docs/results/data/session-v15-offline-scan.json`, the raw scan results. `.gitignore` excludes them. Step 24 copies their counts and any hits into the results file by hand.
- Owner-private, never committed: the API key file, and the marker seed (kept on paper, not on the workstation's disk)

**Interfaces:**
- Consumes:
  - `bench usage` and `bench cancel` (Task 4)
  - `bench latency` (Task 5)
  - `bench markers` and `bench scan` (Task 16)
  - the CLI's common options: `--base-url`, `--api-key-env` (default `STRATA_API_KEY`) and `--out`
- Produces:
  - the facts Phase 1 sets in configuration: the model's name, context size and output limit; how Strata reads its API key; the account Strata runs as
  - the verdicts for V-02, V-03, V-04 and V-15 (Strata alone)
  - the latency baseline numbers

**When:** at the owner's convenience, before Phase 1's acceptance (section 16, D-49). Tasks 4, 5 and 16 must be committed first.

**Remote session.** The owner is abroad and reaches the workstation only through RustDesk or SSH. No step in this session reboots the workstation or cuts its power. A failed restart would leave the owner locked out until someone on site helps. Part F needs physical access, so it is deferred and is not part of this session.

**Preparation needed before the sitting:**
- A copy of this repository at the commit of Task 16.
- RustDesk installed as a Windows service with unattended access, so that it keeps working when no one is logged in.
- The OpenSSH Server service set to start automatically, as a second way in.
- No Windows Update restart pending or scheduled during the session (Settings, Windows Update). An unplanned restart is the main remote risk.
- The model, Qwen3.8-Flash-Next at IQ3_S, already downloaded in Strata.
- About three hours.

Run long foreground commands, such as `strata serve` in Step 5, in a RustDesk window rather than an SSH session. A dropped SSH connection ends the process it started.

**Strata facts used here.** They come from Strata's `docs/`, version 0.2.23 documentation, verified 2026-11-29. Items marked *unverified* are discovery steps: the session finds the answer and records it.

- **Install.** `TERMINAL_LAUNCH.md` gives `irm -TimeoutSec 120 https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex`. It needs no administrator rights and puts `strata` on the PATH. A versioned installer URL and a published checksum are *unverified*.
- **Serve.** `TERMINAL.md` gives `strata serve --profile <profile.json> --port <n>`, with the options `--offline`, `--ready-file ABSOLUTE_PATH` and `--shutdown-timeout`. Profile keys are set with `strata profile set NAME KEY=VALUE`. They include `host`, `port`, `parallel` and `offline`.
- **API key.** `DETAILS.md` (Network access) gives three ways: `"api_key"` in the config, `--api-key` at setup, or the `STRATA_API_KEY` environment variable. Which of them `strata serve` reads is *unverified*.
- **API monitor and session files.** `api_monitor` is off by default, and its endpoints then answer 404 (`DETAILS.md`, API request monitor). Session files exist only with `--slot-save-path` or `"slot_save_path"`.
- **Conversation cache.** By default it parks conversations in host RAM (`DETAILS.md`). `--conversation-spill-persist` is opt-in. Its default is described as "a per-process folder removed when the engine ends", which suggests an SSD tier that writes to disk during a normal run. Whether that tier is active by default, where it writes, and what turns it off are *unverified*.
- **Tokens.** Strata's streamed answer "ends with a chunk that carries `usage` and `timings`" (`BENCHMARK_PROTOCOL.md`). Whether this happens without `stream_options.include_usage` is *unverified*. So is the name of the reasoning field.
- **Cancellation.** "Closing the connection or pressing stop in your app stops the model" (`DETAILS.md`). `GET /v1/telemetry` reports `work.active` (`TERMINAL_TELEMETRY_FIELDS.md`).
- **Updates.** `STRATA_UPDATE_CHECK=0` turns off the launch monitor's daily feed check (`SAFETY.md`). `strata serve` never downloads.
- **Context and output.** Context is chosen at setup (`--context`, 8K to 262K). `max_tokens` of -1, 0 or left out means no output cap (`DETAILS.md`).
- **Logs and dumps.** The engine log is `strata-<model>.log`, and the app's crash logs are in `%LOCALAPPDATA%\Strata\logs`. Dumps are written as `strata-stall-<pid>.dmp`, and also to `C:\Windows\LiveKernelReports\WATCHDOG` and `C:\Windows\Minidump` (`TROUBLESHOOTING.md`, `SAFETY.md`, `DETAILS.md`). The Windows path of the runtime state folder is *unverified*.
- **Start at boot.** Whether `strata serve` runs in a non-interactive session started by Task Scheduler is *unverified*. That is what V-02 tests.

#### Part A: Preparation

- [ ] **Step 1: Record the machine.** In an elevated PowerShell, record:
  - `(Get-CimInstance Win32_OperatingSystem).Version`
  - the driver line of `nvidia-smi`
  - `(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory`
  - free space from `Get-PSDrive -PSProvider FileSystem`
  - from `Get-LocalUser | Where-Object Enabled`: the number of enabled accounts, and whether any account other than the owner's is in `Administrators` (sections 2 and 13.2). Never record account names.

- [ ] **Step 2: Pin and install Strata's terminal installation.**
  1. Pick the latest release.
  2. Look on the releases page for a versioned `install.ps1` for that tag.
  3. Download it to a file with `Invoke-WebRequest -OutFile`, read it, and record `Get-FileHash -Algorithm SHA256`.
  4. Run it from the file and record `strata --version`.

  If only the `latest` URL exists, record the installer's hash and the installed version. Pinning then relies on never running `strata update`. Record this as a consequence for section 7.1.

- [ ] **Step 3: Stop the desktop application's server and its start at login,** in the desktop app's settings. Record which settings changed. `Get-NetTCPConnection -LocalPort 8080 -State Listen` must then show nothing.

- [ ] **Step 4: Create the API key and find how Strata reads it.**
  1. In PowerShell 7, run `$k = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))`.
  2. Find out, with `strata config show` and the profile file, whether `strata serve` reads `"api_key"` from the run config or only `STRATA_API_KEY`.
  3. Store the key in a file that only the owner can read: `icacls <file> /inheritance:r /grant:r "<owner>:R"`.

  The key never goes into the repository, a results file or a command-line argument. For toolkit runs, set `$env:STRATA_API_KEY` in the current session only.

- [ ] **Step 5: Apply section 7.1 to the profile and verify each line.**
  1. Set host `127.0.0.1`, port `8080`, `parallel` 1 and `offline` true.
  2. Set no `slot_save_path`, no `--conversation-spill-persist`, no `api_monitor`, and no tunnel, MCP server or web search.
  3. Set `STRATA_UPDATE_CHECK=0` as a machine environment variable.
  4. Start the chosen model in the foreground: `strata serve --profile <profile> --port 8080 --offline`.
  5. Verify that:
     - `curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:8080/api-monitor` gives `404`;
     - a chat request without the key is refused;
     - `Get-NetTCPConnection -LocalPort 8080 -State Listen` shows only `127.0.0.1`.

  Record one table row per setting: its value and how it is set.

- [ ] **Step 6: Install the toolkit.** Install Bun at the version in `package.json` `packageManager`, and git. Clone the repository. `bun install --frozen-lockfile && bun test` must pass on the workstation.

#### Part B: The model's limits

- [ ] **Step 7: Record the model's name, context size and output limit** (section 7.3). Read them from three places and record each value with its source:
  - the model ID from `strata models list --installed --output json` and `GET /v1/models`. It should be Qwen3.8-Flash-Next at IQ3_S. Record the exact model file identifier, and the SHA-256 of the model file if Strata reports one;
  - the context size from the run config or the engine's startup log line (chosen with `--context` at setup);
  - any output limit stated by `strata models inspect <model ID> --output json` or the model card.

  Strata applies no cap when `max_tokens` is absent. So the owner also states the output cap that the gateway is to apply (section 7.2), and the results file records it as the owner's decision. Phase 1 puts these three values in configuration.

#### Part C: V-02, Strata at boot with no one logged in

Criterion (section 16): "The model answers after a cold restart, and the privileges it needs are documented."

**Without a restart.** The session is remote, so it does not restart the workstation (see "Remote session" above). Instead, Step 10 starts the scheduled task by hand. A task registered with a password runs in the non-interactive services session (session 0) whether or not anyone is logged in. That tests what is hard about starting at boot: the dedicated account, its rights and file grants, no desktop, and access to the GPU from session 0. What it does not test is the startup trigger firing during a real boot. V-02 is therefore recorded as Inconclusive, with the reason, until a cold restart has been observed. The first restart that happens anyway, for example a Windows Update restart or a power cut, completes it: run the Step 11 checks then and add the result.

- [ ] **Step 8: Prepare a dedicated standard local account for Strata** (Assumption P0-18).
  1. Find where the terminal installation put `strata.exe` (`(Get-Command strata).Source`), and where the model files and profile are.
  2. If they sit in the owner's profile, record that. Grant the Strata account read and execute rights on exactly those folders, or record that a reinstall elsewhere was needed.
  3. Grant it read rights on the API key file.

  Record each grant as a path pattern relative to `%USERPROFILE%` or `%ProgramData%`, with the right granted.

- [ ] **Step 9: Register the task**

```powershell
$cred = Get-Credential   # the Strata account
$action = New-ScheduledTaskAction -Execute "<path-to-strata.exe>" -Argument "serve --profile <profile> --port 8080 --offline --ready-file <C:\ProgramData\irl-agent>\strata-ready.json"
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Register-ScheduledTask -TaskName "IRL Strata" -Action $action -Trigger $trigger -Settings $settings -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Limited
```

Set `STRATA_UPDATE_CHECK=0` for that account. If Step 4 found that Strata reads the key from the environment, set `STRATA_API_KEY` for that account only. The key never goes in the task's arguments, because arguments are visible to other processes. Stop the foreground Strata from Step 5.

- [ ] **Step 10: Start the task without rebooting.** Delete any old ready file, record the time, then run `Start-ScheduledTask -TaskName "IRL Strata"`. Wait until `<C:\ProgramData\irl-agent>\strata-ready.json` appears. Do not run `shutdown` or `Restart-Computer`.

- [ ] **Step 11: Check the non-interactive start.**
  - `Get-Item <C:\ProgramData\irl-agent>\strata-ready.json | Select LastWriteTime` must be later than the time recorded in Step 10.
  - `Get-Process strata* -IncludeUserName | Select UserName, SessionId` must show the Strata account and session 0.
  - `nvidia-smi` must show the process using the GPU.
  - `bun run bench usage --out docs/results/data/session-v02-usage.json` must answer.

  After a later cold restart (see "Without a restart" above), run the same checks. The ready file must then be earlier than the first logon. Log in through RustDesk for this, because `query user` shows RustDesk logons but not SSH logons.

- [ ] **Step 12: If V-02 fails.**
  1. Record the error from Task Scheduler's history and from the engine log, `strata-<model>.log`.
  2. Repeat Steps 9 to 11 with the owner's account and "run whether user is logged on or not".
  3. If that also fails, an administrator account is the last resort. Use it only on the owner's explicit decision, recorded with the reason (section 12.3: "Strata's privileges on Windows are checked in V-02").

  Record:
  - the account type, and whether it is an administrator;
  - the user rights it holds ("Log on as a batch job" is granted at registration; confirm it in `secpol.msc`);
  - the file grants;
  - whether the GPU works in the non-interactive session;
  - the time from the task's start to ready.

  Propose section 13.1's "Runs as" value for Strata.

#### Part D: V-03 token counts and V-04 cancellation

Criteria (section 16):
- V-03: "Counts are present on streamed and plain replies, or a fallback is chosen."
- V-04: "Strata stops generating within a few seconds." Within 5 s (Assumption P0-09).

- [ ] **Step 13: V-03.** Run `bun run bench usage --out docs/results/data/session-v03-usage.json`. For each of plain, streamed with `include_usage`, and streamed without it, record whether `usage` and `timings` are present, and the counts. Record the reasoning field name that appeared. If streamed replies lack usage without the option, propose the fallback: the gateway sets `stream_options.include_usage` itself, as the bench proxy does (Assumption P0-17).

- [ ] **Step 14: V-04, streamed.** Run `bun run bench cancel --runs 5 --limit-s 5 --out docs/results/data/session-v04-cancel-stream.json`. While it runs, watch `strata monitor` and confirm that its active-request count matches the probe's readings of `work.active`.

- [ ] **Step 15: V-04, plain.** Run `bun run bench cancel --non-stream --runs 5 --limit-s 5 --out docs/results/data/session-v04-cancel-plain.json`. If plain requests do not stop, record it. The consequence for section 7.2 is that the gateway must stream to Strata even for plain client requests.

#### Part D2: Latency baseline (a measurement, not a test)

The owner finds time to first token slow on this model and wants a baseline to optimize against. This part maps to no V item and gates nothing (D-49). The 10 s target is a reference point only (Task 5).

- [ ] **Step 15b: Measure the baseline.** Strata serves under the scheduled task from Part C, with no other load.
  1. Run `bun run bench latency --target-tokens 30000 --runs 3 --limit-s 10 --out docs/results/data/latency-baseline.json`.
  2. To show how first-token time grows with prompt length, run it again with `--target-tokens 10000 --out docs/results/data/latency-baseline-10k.json`.
  3. Record the settings the numbers depend on:
     - the model file identifier;
     - the context size;
     - the conversation-cache settings from the engine's startup log line;
     - the profile's `parallel` value;
     - the NVIDIA driver version.
  4. Write `docs/results/latency-baseline.md`. Give one table per target size, with prompt tokens, each run's first token and first answer in seconds, the worst first token, and whether the target was met. Add the prompt rate derived as prompt tokens divided by first-token time, labelled as derived. Set the owner's generation figure (about 100 to 120 tokens per second) beside the decode rate in `usage.json` from Step 13.
  5. State in the file that it is a baseline for later optimization work and not a pass or fail result.

#### Part E: V-15 for Strata alone, and the conversation cache on disk

Criterion (section 16): "The markers are found nowhere, including Strata's logs, temporary folders and crash dumps."

Section 12.6 adds what the privacy report covers: "on the disk, in the page file, in Strata's caches and in crash dumps". This sitting covers Strata alone. The repeat with the service in the path belongs to Phase 1 (Assumption P0-12).

- [ ] **Step 16: Start.**
  1. Record `$t0 = (Get-Date).ToUniversalTime().ToString("o")`.
  2. In the same session, run `$env:BENCH_MARKER_SEED = Read-Host -MaskInput "seed"` and type a fresh random seed of at least 16 characters. The seed then appears neither on screen nor in PSReadLine history.
  3. Write the seed on paper. It never goes on the workstation's disk.

  `bench markers` and `bench scan` print `seed check: <8 hex characters>` to the console after reading the seed and before sending or scanning anything. The code is derived from the seed and cannot be used to rebuild the markers. It shows whether the seed was typed the same way each time. Every later step that enters the seed compares the code with the one on paper. If it differs, press Ctrl-C at once, type the seed again and rerun the command with the same options.

- [ ] **Step 17: Send, and watch the cache folders.**
  1. Run `bun run bench markers --seed-env BENCH_MARKER_SEED --per-path 12 --out docs/results/data/session-v15-sent.json`. With 12 per path, the `long` requests build up 12 parked conversations of about 20,000 tokens each. Write the `seed check` code it prints first on the paper, next to the seed.
  2. While the `long` requests run, look for a `conversation-spill` folder or any other per-process folder under Strata's data folder and the runtime state folder (`STRATA_RUNTIME_DIR`, or the defaults named in `TERMINAL.md`).
  3. Record whether files exist and their total size.

- [ ] **Step 18: Provoke the failure paths.**
  1. Start `bun run bench markers --seed-env BENCH_MARKER_SEED --per-path 4 --first-index 60` again. Step 17 used indices 0 to 59, so new markers start at 60.
  2. During its `long` requests, kill Strata with `Stop-Process -Name strata* -Force`.
  3. Wait for the scheduled task to restart it. If Strata is not back within 2 minutes, start it with `Start-ScheduledTask -TaskName "IRL Strata"` and record that the automatic restart did not happen.
  4. Record whether any spill or per-process folder was left behind, and its size.
  5. If a folder was found in Step 17 or here, find the option that turns the tier off. Try `--conversation-cache-mib 0` first. Record the option.

  K/V data is binary, so a text search cannot find it. Record the folder finding against section 7.1's "Conversation spill … Not enabled", separately from the marker result.

  `--count` for the scan is the highest index sent plus one. That is 80 when Step 18 completed all 20 of its markers. If the kill cut the run short, use the last index in its output plus one.

- [ ] **Step 19: Check that the monitor stays off.** `curl.exe -s -o NUL -w "%{http_code}" -H "Authorization: Bearer $env:STRATA_API_KEY" http://127.0.0.1:8080/api-monitor` must give `404`.

- [ ] **Step 20: Scan while Windows runs.** In an elevated PowerShell (so that system folders are readable), run `bun run bench scan --seed-env BENCH_MARKER_SEED --count <n> --since $t0 --root C:\ --root <every other fixed drive> --out docs/results/data/session-v15-scan.json`. The `seed check` code must match the paper.
  1. Record `filesScanned`, `bytesScanned` and `skipped`. The JSON file stays local (it is ignored by git), so these numbers and any hits are copied into the results file in Step 24.
  2. Copy the skipped paths from the console into the results file as categories only, for example "page file", "hibernation file", "registry hives in use".
  3. Run `Remove-Item Env:BENCH_MARKER_SEED`.

#### Part F: The page file, read offline

**Deferred: not part of the remote session.** This part needs someone at the machine to cut the power and boot a live USB system, and the live system would have no remote access. The remote session skips it. The page-file part of V-15 is recorded as Not tested, with the reason "needs physical access", and the rest of the session stands. Steps 21 to 23 are kept for a later visit with someone on site.

The page file cannot be opened while Windows runs. Section 12.6 asks for it to be searched, and section 13.2 clears it only at a clean shutdown. The disk is not encrypted (D-36), so the page file can be read from another operating system after a power loss (Assumption P0-19).

- [ ] **Step 21: Load memory, then cut power.**
  1. Type the seed from paper with `Read-Host -MaskInput`. Run `bun run bench markers --seed-env BENCH_MARKER_SEED --per-path 4 --first-index <n>`, where `<n>` is the `--count` used in Step 20. The `seed check` code must match the paper. The model is loaded, so system memory is under pressure. Add 20 to `<n>` for the offline scan.
  2. With the owner's agreement to the small risk of a hard power-off, hold the power button until the machine is off. This skips the shutdown that clears the page file.

- [ ] **Step 22: Boot the live USB system** and mount the Windows system volume read-only: `sudo mount -t ntfs3 -o ro <partition> /mnt/win`, or `ntfs-3g -o ro`. Never mount it read-write. If both refuse because the volume is marked unclean, do not force it. Record V-15's page-file part as Inconclusive with the reason, and go to Step 24.

- [ ] **Step 23: Scan offline.**
  1. In a shell, run `read -rs BENCH_MARKER_SEED && export BENCH_MARKER_SEED` and type the seed.
  2. Set `USERPROFILE=/mnt/win/Users/<owner account>` and `USERNAME=<owner account>`, so that hit paths are sanitized.
  3. Run `bun run bench scan --seed-env BENCH_MARKER_SEED --count <n> --file /mnt/win/pagefile.sys --file /mnt/win/swapfile.sys --file /mnt/win/hiberfil.sys --root /mnt/win --since <t0> --out <usb>/session-v15-offline-scan.json`. The `seed check` code must match the paper. A different keyboard layout on the live system is the likeliest cause of a mismatch.
  4. Record which of the three files existed, and `filesScanned`, `bytesScanned` and `skipped`.
  5. Unmount and reboot into Windows. The scheduled task starts Strata again. This is a cold restart, so run Step 11's checks and complete V-02.
  6. Copy the JSON into `docs/results/data/`. It is ignored by git and stays local; Step 24 copies its numbers and any hits into the results file.

#### Part G: Write up

- [ ] **Step 24: Write the results.**
  1. Fill `docs/results/workstation-session.md` from the template: model and limits, then V-02, V-03, V-04 and V-15. V-02 is Inconclusive until a cold restart has been observed (Part C, "Without a restart"); record the non-interactive start's checks and the privileges. V-15 passes when the scans run show zero hits. The page-file part is Not tested in the remote session (Part F is deferred), and Inconclusive if a later offline scan cannot mount the volume. The raw scan JSON is not committed, so copy into the V-15 section by hand, for each scan: `filesScanned`, `bytesScanned`, `skipped`, the number of hits, the sanitized path, marker index and encoding of each hit, and that the `seed check` code matched the paper at every entry.
  2. Write the first section of `docs/security/privacy-verification.md`, "Strata alone", in section 12.6's form:
     - what was tried: the marker paths, the forced kill, the cache folders, the scans while running and offline;
     - what was found;
     - how severe each finding is;
     - what was changed, or that the item is proposed for section 12.5 with its reason.

- [ ] **Step 25: Review and commit.** The reviewer checks that no key, seed, seed check code, marker, account name or private path appears in any file, and that `git status` does not list the two scan JSON files. Then `git add docs/results docs/security && git commit -m "Record the workstation session: model limits, V-02, V-03, V-04, latency baseline and V-15 for Strata"`.

---

### Task 9: V-10 model benchmark and gate (withdrawn)

Withdrawn. V-10 is withdrawn; the owner chose the model from direct experience (D-49).

---

### Task 10: Runtime stand-in for V-13 (withdrawn)

Withdrawn. V-13 now runs on the real control service for a week once Phase 1 is complete (section 16).

---

### Task 11: V-13 week and V-14 precursor (withdrawn)

Withdrawn. V-13 runs on the real service after Phase 1, and V-14 runs at the ends of Phases 1 and 2 (section 16), so no stand-in run is needed.

---

### Task 12: V-02 (merged)

Merged into Task 8, Part C.

---

### Task 13: V-03 and V-04 (merged)

Merged into Task 8, Part D.

---

### Task 14: V-05 the `machine_busy` reply (moved)

Moved to Phase 3, with the other client tests (section 16). The `fake --busy-status` command from Task 4 is ready for it.

---

### Task 15: V-18 alternating two long sessions (moved)

Moved to after Phase 2, where it runs with real turns (section 16). It consumes `bench alternate` (`probeAlternate`, `summarizeAlternate`), which Task 5 has already built in Phase 0. The client is pointed at the control service, so that changes of holder are real turns.

---

### Task 16: Marker probe and disk scanner for V-15 (code)

**Files:**
- Create:
  - `bench/src/markers/markers.ts`
  - `bench/src/markers/scan.ts`
  - `bench/src/commands/markers.ts`
  - `bench/src/commands/scan.ts`
- Modify: `bench/src/cli.ts` (register both commands)
- Test: `bench/test/markers.test.ts`, `bench/test/scan.test.ts`

**Interfaces:**
- Consumes:
  - `buildConversation(opts: { seed: number; nonce: string; codeWord: string; approxChars: number }): ChatMessage[]` (Task 5)
  - `StrataClient` and `CliIo` (Task 4)
  - `measureChatStream` (Task 3)
  - `startFakeModelServer` (Task 2, tests only)
- Produces:
  - `function markerFor(seed: string, index: number): string`. The result is `"IRLMK"` followed by the first 20 uppercase hex characters of HMAC-SHA256(seed, String(index)).
  - `function markerPatterns(marker: string): { utf8: Uint8Array; utf16le: Uint8Array }`
  - `type MarkerPath = "plain" | "stream" | "stream-aborted" | "plain-aborted" | "long"`
  - `interface MarkerSendResult { sent: { index: number; path: MarkerPath; status: number | null }[] }`
  - `function sendMarkers(client: StrataClient, opts: { seed: string; perPath: number; firstIndex?: number }): Promise<MarkerSendResult>`. Markers are numbered from `firstIndex` (default 0) in path order. `firstIndex` lets repeat runs in one session use new markers.
  - `interface ScanFs { readdir(dir: string): Promise<{ name: string; isDirectory: boolean; isFile: boolean; isSymbolicLink: boolean }[]>; stat(path: string): Promise<{ mtimeMs: number; size: number }>; read(path: string, chunkBytes: number, onChunk: (b: Uint8Array) => void): Promise<void> }`
  - `const nodeScanFs: ScanFs`
  - `interface ScanHit { path: string; markerIndex: number; encoding: "utf8" | "utf16le" }`
  - `interface ScanResult { since: string | null; roots: string[]; files: string[]; filesScanned: number; bytesScanned: number; skipped: number; hits: ScanHit[] }`
  - `function scanForMarkers(opts: { roots: string[]; files?: string[]; since: Date | null; markers: string[]; chunkBytes?: number; fs?: ScanFs; onSkip?: (path: string, reason: string) => void; sanitize: (p: string) => string }): Promise<ScanResult>`
  - `function sanitizePath(p: string, env: { USERPROFILE?: string; USERNAME?: string; HOME?: string; USER?: string }): string`
  - Commands:
    - `markers --seed-env BENCH_MARKER_SEED [--per-path 4] [--first-index 0] --out <file>`
    - `scan --seed-env BENCH_MARKER_SEED --count <n> [--since <ISO>] [--root <dir>]... [--file <path>]... --out <file>`. At least one `--root` or `--file` is required, and `--root` requires `--since`.
  - The seed must be at least 16 characters. It is read only from the environment, and is never printed or written.

Rules:
- Markers are derived from the seed and never stored. The scan regenerates them, so no marker list exists on any disk to be found.
- When `sendMarkers` runs again, it continues numbering from `firstIndex`. The session passes the running total.
- The `long` path makes the marker the code word of a `buildConversation` of `approxChars` 80,000 (about 20,000 tokens at four characters per token; the exact size does not matter). This reaches the conversation cache.
- The aborted paths close the connection after the first chunk.
- The scanner never follows symbolic links or directory junctions. On Windows, `lstat` reports a junction as a symbolic link.
- Under `roots`, it skips files with `mtimeMs < since`. Paths in `files` are scanned whatever their age, because a page file keeps an old timestamp.
- It reads every file in chunks (default `chunkBytes` 1 MiB) and carries over the last `maxPatternLength - 1` bytes, so a marker split across two chunks is still found. A file is never loaded whole.
- A file it cannot open or read counts as skipped. Its path goes to `onSkip` (the console) and never into the result.
- Hit paths pass through `sanitize`. `sanitizePath` replaces the user-profile prefix with `%USERPROFILE%` (or `$HOME`), and any other occurrence of the user name with `%USERNAME%`. Both replacements ignore case.

- [ ] **Step 1: Write the failing tests**

```ts
test("markers are deterministic, distinct and seed-dependent", () => {
  expect(markerFor("seed-0123456789ab", 0)).toBe(markerFor("seed-0123456789ab", 0));
  expect(markerFor("seed-0123456789ab", 0)).not.toBe(markerFor("seed-0123456789ab", 1));
  expect(markerFor("seed-0123456789ab", 0)).toMatch(/^IRLMK[0-9A-F]{20}$/);
});
test("utf16le pattern interleaves zero bytes", () => {
  expect([...markerPatterns("AB").utf16le]).toEqual([0x41, 0, 0x42, 0]);
});
test("sendMarkers covers every path, honours firstIndex, and its result holds no marker", async () => {
  // fake server; perPath 1, firstIndex 10 → 5 entries with indices 10..14, one per MarkerPath;
  // the long request's messages contain markerFor(seed, 14); JSON.stringify(result) contains no markerFor(seed, i)
});
test("scan finds a marker split across a chunk boundary, in both encodings", async () => {
  // temp dir: a.bin has the utf8 marker starting at byte 5, chunkBytes 8; b.bin has the utf16le marker → two hits
});
test("scan ignores old files under roots but scans listed files whatever their age", async () => {
  // utimes both to the past; one under --root, one passed in files → exactly one hit, from the listed file
});
test("scan reads a large file in chunks only", async () => {
  // fake ScanFs reporting a 3 MiB file, serving it through onChunk in 1 MiB pieces with a marker across
  // the second boundary → one hit; read() was called with chunkBytes 1048576
});
test("scan does not follow links and counts unreadable files as skipped", async () => {
  // fake ScanFs: a symbolic-link directory that contains a marker, and a file whose read throws
  // → no hit from the link, skipped 1, onSkip called once, result JSON excludes that path
});
test("sanitizePath hides the profile and the user name", () => {
  const env = { USERPROFILE: "C:\\Users\\example-user", USERNAME: "example-user" };
  expect(sanitizePath("c:\\users\\example-user\\AppData\\Local\\Strata\\x.log", env)).toBe("%USERPROFILE%\\AppData\\Local\\Strata\\x.log");
  expect(sanitizePath("D:\\data\\example-user\\f.txt", env)).toBe("D:\\data\\%USERNAME%\\f.txt");
  expect(sanitizePath("/mnt/win/Users/example-user/x", { USERPROFILE: "/mnt/win/Users/example-user", USERNAME: "example-user" })).toBe("%USERPROFILE%/x");
});
test("cli: scan refuses a short seed, a root without --since, and no root or file", async () => {});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/markers.test.ts bench/test/scan.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** both modules and both commands. `nodeScanFs` uses `node:fs/promises`:
  - `readdir` with `withFileTypes`, whose `isSymbolicLink` follows `lstat` semantics;
  - `stat`;
  - `open` plus `read` in a loop with one reused buffer.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add marker probe and disk scanner for V-15"`.

---

### Task 17: V-15 marker search (merged)

Merged into Task 8, Parts E and F.

---

### Task 18: Session close-out (session)

**Files:**
- Modify, by the owner or by a worker the owner explicitly instructs (WORKFLOW forbids a worker from editing a spec on its own):
  - `ARCHITECTURE.md`
  - `README.md` (the Phase 0 roadmap checkbox, if it is not yet ticked)
- Modify: `docs/results/workstation-session.md` (record of the owner's decisions)

**Interfaces:**
- Consumes: Task 8's results file, privacy report section and latency baseline.
- Produces: an architecture that reflects what the session observed.

- [ ] **Step 1: The owner decides each proposed edit** and records the decision under the matching `Consequences` line. The expected edits are:
  - Section 7.1: how each setting is applied, the API key mechanism, the version-pinning method, and the conversation-cache finding.
  - Section 7.2: the token-count source (V-03), and the cancel behaviour for plain requests (V-04).
  - Section 7.3: the model's name (Qwen3.8-Flash-Next, IQ3_S, with its exact file identifier) and limits. A pointer to `docs/results/latency-baseline.md` may replace the "for scale only" figure.
  - Section 13.1: Strata's "Runs as" (V-02).
  - Section 12.5: the page-file risk as observed.
  - Section 16: status notes for V-02, V-03, V-04, and V-15 for Strata alone.

- [ ] **Step 2: Apply the approved edits.** Update the "Last updated" line in ARCHITECTURE.md, and tick Phase 0 in README.md if it is not yet ticked.

- [ ] **Step 3: Review and commit.** The reviewer checks that every edit traces to a session result and that no ID was reused or renumbered. Then `git add ARCHITECTURE.md README.md docs/results && git commit -m "Apply workstation session results to the architecture"`.

---

## Closing notes: where the tests that left Phase 0 now belong

Section 16 now fixes where each test runs. This plan follows it. These notes record what each later run can reuse, and what Phase 0 no longer does.

- **V-10** is withdrawn (D-49). The benchmark runner, the gate summary and the stability session (Tasks 6, 7 and 9) are gone with it. Section 7.3 keeps only a smoke check after Strata upgrades, done through the client, which needs no tooling. Task 5's latency probe remains as a baseline for optimization, not a gate. Re-running `bench latency` after an upgrade or a settings change shows whether first-token time improved.
- **V-13** runs on the real control service for a week once Phase 1 is complete. The stand-in (Tasks 10 and 11) is withdrawn. Any early warning about Bun on Windows now comes from that week.
- **V-14** runs in two parts, at the end of Phase 1 and at the end of Phase 2. The Phase 0 precursor (a hard kill and a heartbeat-based outage measure) is withdrawn with Task 11.
- **V-15** runs for Strata alone in Task 8. It is repeated at the end of Phase 1 with the service in the path, and again in Phase 5 with the reverse proxy in front. Both repeats reuse `bench markers` and `bench scan` from Task 16 and add sections to `docs/security/privacy-verification.md`.
- **V-18** runs after Phase 2 (Task 15). Its probe, `bench alternate`, is built in Phase 0 by Task 5. For V-18 it is pointed at the control service, so that changes of holder are real turns. Strata's conversation cache can park conversations in host RAM, so the delay may be smaller than section 4.2 expects. The run should record the cache settings in effect.
- **V-05** runs in Phase 3. `bench fake --busy-status <n>` (Task 4) answers with the section 7.2 envelope for any status. The plugin hooks to check are `retry` (`event.error.status`, `event.decision`) and `http.response`, which receives the response with its status (docs/build/plugins/server, verified 2026-11-29). To point OpenCode at the fake, a project file `.opencode/opencode.json` declares a provider under `providers` with these entries:
  - `"package": "@opencode/ai/providers/openai-compatible"`
  - `settings.baseURL` ending in `/v1`
  - `env` naming a credential variable
  - per-model `limit: { context, output }`

  These come from docs/providers and docs/config, verified 2026-11-29. Withdrawn Task 6 would have generated this file, so Phase 3 writes it by hand or rebuilds the generator. Use `opencode run --standalone`, which runs a private server instead of the background service.
- **The recording proxy in Task 3 has no Phase 0 consumer any more.** It was built for the benchmark runner. Task 3 was in progress when the design changed, so it stays as specified. Phase 1's gateway can reuse its measurement parts (`parseSse`, `measureChatStream`, `deriveRates`) for request records.
- **The page file.** Section 12.6 asks for the page file to be searched. Section 12.5 lists it as an accepted risk. Task 8 Part F reads it offline after a power cut. Part F needs someone at the machine, so it is deferred from the remote session to a later visit. If the volume cannot be mounted read-only, that part is recorded as Inconclusive, not dropped.

## Assumptions

Each is a decision the spec leaves open. Under D-46 each is a Proposed default. Numbers of withdrawn assumptions are not reused: P0-01 to P0-03, P0-05 to P0-08, P0-10 and P0-11 served only withdrawn or moved tasks and are retired.

- **P0-04** Latency baseline: first token means the first nonempty reasoning, answer or tool-call delta (Strata's protocol definition). It is measured cold (no cached prefix), at 30,000 ± 2% prompt tokens, in 3 runs. The 10 s figure is a target to optimize towards, not a gate.
- **P0-09** For V-04, "within a few seconds" means 5 s, for both streamed and plain requests.
- **P0-12** V-15 in Phase 0 covers Strata alone. Markers are derived from a seed that is never stored. Every fixed drive is scanned for files modified since the test started, in UTF-8 and UTF-16LE, and the page, swap and hibernation files are scanned offline whatever their age.
- **P0-13** V-18 uses two 30,000-token conversations and 6 switches. An answer is correct when it carries the conversation's own code word.
- **P0-14** Package names are `@irl/shared`, `@irl/service`, `@irl/bench` and `@irl/plugin`.
- **P0-15** CI runs on GitHub Actions on Ubuntu and Windows, with actions pinned by commit SHA and `bun audit` on every build.
- **P0-16** Session results, the latency baseline and their JSON are committed under `docs/results/`. The exception is the raw V-15 scan JSON, which `.gitignore` keeps local; its counts and hits are copied into the results file. The V-15 write-up goes to `docs/security/privacy-verification.md`, the location section 12.6 names, as its first section.
- **P0-17** The measuring proxy adds `stream_options.include_usage` to streamed requests that lack it, and records that it did so. The same is proposed for the gateway if V-03 finds usage missing without the option.
- **P0-18** V-02 first tries a dedicated standard local account for Strata, then the owner's account, and an administrator account only by the owner's explicit decision.
- **P0-19** The page file is read by cutting power after a marker run under memory pressure. This skips the clearing at clean shutdown. The system volume is then mounted read-only from a live Linux USB system and scanned with the same toolkit. A volume that will not mount read-only makes this part Inconclusive.

## Self-review

- **Spec coverage.**
  - Section 19, Phase 0 ("the project scaffold and the test toolkit: a fake model server, stream measurement, a Strata client with its probes, and the disk scanner for the privacy report"): Tasks 1, 2, 3, 4 and 16. Task 5 adds the latency baseline and V-18 probes, by owner decision.
  - Section 16, "The workstation session" (V-02, V-03, V-04, V-15, and the model's name and limits): Task 8, Parts B to F. The latency baseline is Part D2.
  - Section 7.1 settings: Task 8 Step 5.
  - Section 12.6 privacy report, Strata part (disk, page file, caches, crash dumps): Task 8 Parts E to G.
  - Architecture updates: Task 18.
  - V-05, V-13, V-14 and V-18 are placed as section 16 states, with notes on reuse.
  - The V-18 probe is built in Phase 0 by Task 5 and consumed by Task 15.
- **Step scan.** Every code step names a file, exact signatures and the spec values. Every session step names its command, what to observe and where the result goes. The open questions about Strata are explicit discovery steps that record the answer:
  - the versioned installer (Step 2);
  - the key mechanism (Step 4);
  - the model's limits (Step 7);
  - the spill tier (Steps 17 and 18);
  - start in a non-interactive session (Steps 9 to 12);
  - usage without `include_usage` and the reasoning field name (Step 13);
  - the runtime state folder (Step 17).
- **Type consistency.** Task 16 consumes `buildConversation` (Task 5), and `StrataClient`, `CliIo`, `measureChatStream` and `startFakeModelServer` (Tasks 2 to 4), with the names those tasks define. Task 15 consumes Task 5's `probeAlternate` and `summarizeAlternate`.
- **Review Focus.** Each item's tests sit in a task that remains: Tasks 3, 4 and 16. Item 3 is also measured on the engine in Task 8 Step 14.
- **Proportion.** Code blocks hold test names, assertions and PowerShell only. No function body is written out.
