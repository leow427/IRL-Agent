# Phase 0: Model Benchmark and Core Pre-Build Tests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, reviewed by a fresh reviewer and committed once, at its end.

**Goal:** Run the model benchmark as a gate (V-10), then the pre-build tests that concern the core (V-02, V-03, V-04, V-05, V-13, V-14, V-15, V-18), and record the results so that ARCHITECTURE.md can be updated.

**Architecture:** The plan has two kinds of task. Code tasks build a small benchmark and probe toolkit in `bench/`, test-first, against a fake OpenAI-compatible model server, so every code task runs on any developer machine. Runbook tasks are procedures that the owner carries out by hand on the workstation with that toolkit, each ending in a results file under `docs/results/`. The first code task also creates the repository scaffold that Phase 1 builds on.

**Tech Stack:** TypeScript (strict), Bun (runtime, `bun test`, `bun:sqlite`, `bun build --compile`), Zod; on the workstation: Strata (terminal installation), upstream OpenCode, Windows Task Scheduler, PowerShell.

**Spec:** `ARCHITECTURE.md` (sections 2, 7, 13, 16 and 19 above all), `WORKFLOW.md`, `README.md`.

**Status labels in this plan.** Statements taken from the spec keep the spec's IDs. Decisions this plan makes where the spec is silent are labelled **Assumption P0-nn** and listed in section "Assumptions" at the end. They are Proposed, in the spec's sense, until the owner approves the plan.

## Global Constraints

- Phase 0 order (section 19, D-31): V-10 runs first and is a gate. "If no model passes, the project stops and reconsiders the model or the engine." No task after Task 9 starts unless a model has passed.
- Gate values (section 7.3), placeholders the owner may adjust: "6 of the 10 tasks solved, with replies that start within 10 seconds on a 30,000-token conversation."
- Workstation (section 2): Windows 11 Pro, RTX 5090 with 32 GB of video memory, 64 GB of system memory. The owner is the only user at this stage and reaches the workstation directly.
- Strata settings to apply and verify (section 7.1): listen `127.0.0.1:8080`; API key set and known only to the caller; `parallel` 1; `api_monitor` off; conversation spill and session files not enabled; `--offline` on; `STRATA_UPDATE_CHECK` `0`; tunnels, web search and MCP servers not configured; version pinned with the installer's checksum recorded. The desktop application must not serve a model at the same time.
- Records only (D-07): no prompt, reply, file content, file name or repository name is ever logged, written to disk by the toolkit, or put in a results file. Probes hold content in memory only.
- Results files never contain prompts, credentials, personal names, emails, home directory paths, real hostnames or internal addresses. User-profile paths are written as `%USERPROFILE%\...`. Benchmark tasks are named `T01` to `T10` only.
- The repository is public. No attribution lines in commits, PRs or files, and no mention of any AI tool as an author.
- Dependencies (WORKFLOW forbids adding any during a task; this is the complete list for Phase 0):
  - `zod` (runtime, `shared/`): the schemas shared by the service and the plugin (section 14).
  - `typescript` (dev, root): `tsc --noEmit` type checking, because Bun does not type-check.
  - `@types/bun` (dev, root): types for Bun's APIs and `bun:test`.
  - Pin exact versions current when Task 1 starts (on 2026-11-29 the registry showed `zod` 4.6.7, `typescript` 7.0.2, `@types/bun` 1.4.5). Everything else uses Bun or Node built-ins: `Bun.serve`, `fetch`, `bun:sqlite`, `node:util` `parseArgs`, `node:crypto`, `node:fs`, `node:os`.
- Tests are offline and deterministic: the fake model server on `127.0.0.1` port 0, `FakeClock`, temporary directories created and removed per test. No test reaches Strata, OpenCode or the network.
- Scaffold shared with Phase 1: a private root `package.json` with Bun workspaces `shared`, `service`, `bench`, `plugin`; a root `tsconfig.base.json` that each workspace extends; package names `@irl/shared`, `@irl/service`, `@irl/bench`, `@irl/plugin` (Assumption P0-14). Tests live in `<workspace>/test/*.test.ts`.
- Per WORKFLOW: build test-first, one fresh reviewer per round (model opus, effort xhigh), the full suite once before the commit, exactly one commit per task, no stash, checkout, reset, clean or rebase, never edit a spec.

## Review Focus

1. **SSE framing from a real engine.** An event split across two network reads, several events in one read, `\r\n` line endings, `: keep-alive` comment lines, and a stream that ends without `data: [DONE]` (engine killed). Expected: the measurement completes with `completed: false` instead of throwing or hanging. Tests: Task 3, `sse.test.ts` and `stream.test.ts`.
2. **Content leaking into records.** A marker string in a prompt, in a reply, and in an upstream error body. Expected: it appears in no `ProxyRecord`, no result file, no console line and no thrown error message. Tests: Task 3 (proxy), Task 4 (client errors), Task 6 (runner results), Task 16 (marker results).
3. **Client disconnect through the proxy.** OpenCode is killed on a task timeout in the middle of a streamed reply. Expected: the proxy aborts the upstream request, so Strata stops generating and the next task's timings are clean. Tests: Task 3 `proxy.test.ts` and Task 6 timeout test.
4. **Directory junctions and locked files on Windows.** `C:\Documents and Settings` and similar junctions, and files such as `pagefile.sys` that cannot be opened. Expected: the scanner neither follows links nor stops on an unreadable file; it counts the file as skipped. Tests: Task 16 `scan.test.ts` with a fake file system.
5. **Upstream not ready or misconfigured.** Strata still loading (503), the wrong API key (401), or a non-JSON body. Expected: the probe exits with code 2 and a message that names the HTTP status and, where present, the `error.code`, never the body text. Tests: Task 4 `client.test.ts`.

---

## Execution order

| # | Task | Kind | Needs |
|---|---|---|---|
| 1 | Repository scaffold and shared schemas | Code | - |
| 2 | Fake model server | Code | 1 |
| 3 | Stream measurement and recording proxy | Code | 2 |
| 4 | Strata client, usage and cancel probes, CLI | Code | 3 |
| 5 | Long-conversation probes: latency gate and alternation | Code | 4 |
| 6 | Benchmark task runner | Code | 4 |
| 7 | Gate summary and stability session | Code | 5, 6 |
| 8 | Workstation preparation | Runbook | 7 |
| 9 | V-10 model benchmark and gate | Runbook | 8 |
| 10 | Runtime stand-in for V-13 | Code | 9 passed |
| 11 | V-13 week on Windows, with a V-14 precursor | Runbook | 10. Runs for a week alongside 12 to 17 |
| 12 | V-02 Strata at boot with no one logged in | Runbook | 9 passed |
| 13 | V-03 token counts and V-04 cancellation | Runbook | 12 |
| 14 | V-05 the `machine_busy` reply | Runbook | 9 passed |
| 15 | V-18 alternating two long sessions | Runbook | 12 |
| 16 | Marker probe and disk scanner for V-15 | Code | 9 passed |
| 17 | V-15 marker search | Runbook | 12, 16 |
| 18 | Phase 0 close-out | Runbook | all |

Code tasks 1 to 7 come before the gate because the gate needs them. Tasks 10 and 16 build tools for later tests, so they wait for the gate (D-31).

## How runbook tasks follow WORKFLOW

A runbook task is one WORKFLOW task. The owner carries out the procedure; a worker may prepare the results file from the owner's notes and the JSON the toolkit writes. "Test-first" does not apply. The review does: a fresh reviewer checks the results file against the quoted pass criterion, checks that every value was observed rather than assumed, and applies WORKFLOW checks 2, 3 and 7 (privacy, the spec's exact values, no private paths or credentials). The task ends with one commit holding its results file and data files.

Any command result that contradicts this plan or the spec stops the task. The owner records the observation and decides; nobody works around it silently.

## Results file template

Every runbook task creates `docs/results/<id>-<slug>.md` with these sections, in this order:

```markdown
# <Test ID>: <test name>

- **Date run:** YYYY-MM-DD
- **Verdict:** Pass | Fail | Inconclusive
- **Versions:** Strata vX, OpenCode vY, Bun vZ, NVIDIA driver N, model <model ID> (where relevant)
- **Procedure:** docs/plans/phase-0-benchmark-and-core-tests.md, Task <n>

## Criterion
<the completion criterion quoted verbatim from ARCHITECTURE.md section 16, plus any Assumption P0-nn that makes it measurable>

## Observations
<tables of measured values; data files linked from docs/results/data/>

## Deviations
<every step that differed from the procedure, and why>

## Consequences for ARCHITECTURE.md
<proposed edits, each naming the section and the ID; the owner applies them in Task 18>
```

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
service/, plugin/                package.json and tsconfig.json only; Phase 1 and Phase 3 fill them
bench/                           @irl/bench
  src/cli.ts                     command dispatcher and common options
  src/commands/*.ts              one file per CLI command
  src/fake/server.ts             fake OpenAI-compatible model server
  src/measure/clock.ts           Clock, systemClock, FakeClock
  src/measure/sse.ts             SSE event parser
  src/measure/stream.ts          time-to-first-token, gaps, usage, timings from a stream
  src/measure/proxy.ts           recording pass-through proxy, counts and timings only
  src/strata/client.ts           minimal client for Strata (or any compatible server)
  src/probes/usage.ts            V-03
  src/probes/cancel.ts           V-04
  src/probes/conversation.ts     deterministic long conversations and calibration
  src/probes/latency.ts          the gate's 30,000-token latency check
  src/probes/alternate.ts        V-18
  src/tasks/schema.ts            benchmark task and suite schemas
  src/tasks/spawn.ts             process runner with timeout and tree kill
  src/tasks/opencode.ts          OpenCode config, arguments and event counting
  src/tasks/runner.ts            one task, one suite
  src/tasks/soak.ts              the stability session
  src/report/summary.ts          gate verdict and ranking
  src/report/markdown.ts         results tables
  src/standin/standin.ts         V-13 runtime stand-in
  src/standin/report.ts          V-13 analysis
  src/standin/main.ts            compiled entry point
  src/markers/markers.ts         V-15 marker derivation and sending
  src/markers/scan.ts            V-15 disk scanner and path sanitizer
  examples/suite.example.json    a task suite for a throwaway repository
  test/                          one test file per module; fixtures/ for captured output
docs/results/                    one results file per runbook task; data/ for JSON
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

### Task 5: Long-conversation probes: latency gate and alternation (code)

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

Rules this task fixes (Assumptions P0-04 and P0-13):
- A conversation is a system message, `Session <nonce>. The code word for this conversation is <codeWord>. When asked, reply with the code word only.`, followed by alternating user and assistant turns of code-like filler from a seeded PRNG (mulberry32), and a final user turn. The nonce comes first, so no cached prefix can match a new conversation. Each run therefore reads its whole prompt (a cold start).
- Calibration sends the conversation with `max_tokens: 1` and a fresh nonce, reads `usage.prompt_tokens`, rescales `approxChars`, and repeats until it is within `tolerance` (default 0.02) or `maxRounds` (default 4) is reached. If it never converges, the probe fails with exit code 2.
- A latency run is valid when `promptTokens` is within the tolerance of the target and `cachedTokens` is `null` or at most 8 (Strata's boundary allowance in `docs/BENCHMARK_PROTOCOL.md`). `pass` is true when every run is valid and every `ttftS <= limitS`. TTFT includes reasoning, as defined in Task 3.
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

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add 30,000-token latency gate probe and two-session alternation probe"`.

---

### Task 6: Benchmark task runner (code)

**Files:**
- Create: `bench/src/tasks/schema.ts`, `bench/src/tasks/spawn.ts`, `bench/src/tasks/opencode.ts`, `bench/src/tasks/runner.ts`, `bench/src/commands/run.ts`, `bench/examples/suite.example.json`, `bench/test/fixtures/opencode-run-events.ndjson`
- Modify: `bench/src/cli.ts` (register `run`), `bench/src/commands/fake.ts` (add `--scenario tool-capture`)
- Test: `bench/test/task-schema.test.ts`, `bench/test/opencode-events.test.ts`, `bench/test/spawn.test.ts`, `bench/test/runner.test.ts`

**Interfaces:**
- Consumes: `startRecordingProxy`, `ProxyRecord`, `Clock` (Task 3); `startFakeModelServer` (Task 2, tests).
- Produces:
  - `BenchTask` (Zod): `{ id: /^T\d{2}$/; kind: "bugfix" | "feature" | "test"; repo: string; commit: /^[0-9a-f]{40}$/; prompt: string (min 1); setup: string[][] (default []); checkFiles: { from: string; to: string }[] (default []); check: { command: string[] (min 1); timeoutSeconds: number (default 600) }; timeoutMinutes: number (default 30) }`
  - `BenchSuite` (Zod): `{ suite: string; tasks: BenchTask[] (min 1, unique ids) }`
  - `interface Spawner { run(cmd: string[], opts: { cwd: string; env: Record<string, string>; timeoutMs: number; onStdoutLine?: (line: string) => void }): Promise<{ exitCode: number | null; timedOut: boolean }> }`; `const realSpawner: Spawner`
  - `function opencodeConfig(opts: { proxyUrl: string; modelId: string; contextTokens: number; outputTokens: number }): Record<string, unknown>`
  - `function opencodeArgs(opts: { binary: string; modelId: string; prompt: string }): string[]`, which returns `[binary, "run", "--standalone", "--format", "json", "--auto", "--model", "strata-bench/" + modelId, prompt]`
  - `function countToolCalls(lines: string[]): { calls: number; failures: number }`
  - `interface RunContext { suiteDir: string; modelId: string; upstream: string; apiKey: string | null; opencodeBinary: string; contextTokens: number; outputTokens: number; extraEnv: Record<string, string>; spawner: Spawner; clock: Clock; tmpRoot: string; keepWorkdir: boolean }`
  - `interface TaskRunResult { modelId: string; taskId: string; outcome: "solved" | "failed" | "timeout" | "error"; agentExitCode: number | null; toolCalls: number; toolFailures: number; requests: number; requestErrors: number; ttftMedianS: number | null; ttftMaxS: number | null; decodeTpsMedian: number | null; promptTokensMax: number | null; maxGapS: number | null; durationS: number }`
  - `function runTask(task: BenchTask, ctx: RunContext): Promise<TaskRunResult>`; `function runSuite(suite: BenchSuite, ctx: RunContext, onResult: (r: TaskRunResult) => void): Promise<TaskRunResult[]>`
  - Command: `run --suite <path> --model-id <slug> --context-tokens <n> --output-tokens <n> --opencode <binary> [--keep-workdir] --out <path.json>` (plus the common options).

OpenCode facts this task relies on (opencode.ai/docs, verified 2026-11-29; the pinned version is re-checked in Task 8):
- `opencode run` options `--format json` (newline-delimited JSON), `--auto` ("auto-approves permissions that are not explicitly denied") and `--model provider/model` (docs/cli/commands). `--standalone` runs "a private server instead of the background service" (`opencode run --help`, v2.2.5). There is no directory flag, so the working directory sets the project.
- A custom OpenAI-compatible provider is declared under `providers` with `"package": "@opencode/ai/providers/openai-compatible"`, `settings.baseURL` including `/v1`, `env` listing credential variables, and per-model `limit: { context, output }` (docs/providers, docs/config).
- Project configuration is read from `<project>/.opencode/opencode.json` (docs/config).
- V2 permissions are a list of `{ action, resource, effect }` rules. An unmatched action resolves to `ask` (docs/permissions). Built-in tools include `read` (parameters `path`, `offset`, `limit`), `edit`, `write`, `shell`, `glob`, `grep`, `webfetch`, `websearch`, `question` (docs/tools).
- The database path respects `OPENCODE_DB` (docs/cli).
- The event schema of `--format json` is **not documented**. Step 1 captures it from the pinned binary.

`opencodeConfig` returns: `$schema` `https://opencode.ai/config.json`; `model` `strata-bench/<modelId>`; provider `strata-bench` as above, with `env: ["STRATA_BENCH_KEY"]` (the proxy replaces the key, so the value is a dummy); and `permissions` that deny `webfetch`, `websearch`, `question` and `external_directory` for resource `*`. Everything else falls to `--auto`.

`runTask` steps, in order:
1. Make a fresh directory under `tmpRoot`.
2. `git clone --no-hardlinks --quiet <repo> work`, then `git -C work checkout --quiet <commit>`. The harness runs these in its own temporary directory, never in this repository.
3. Run each `setup` command.
4. Write `.opencode/opencode.json` and append `.opencode/` to `work/.git/info/exclude`.
5. Start the recording proxy for this run, collecting records in memory.
6. Run OpenCode with env `ctx.extraEnv` plus `OPENCODE_DB=<run dir>/opencode.db` and `STRATA_BENCH_KEY=unused`, with timeout `timeoutMinutes`. Collect its stdout lines in memory.
7. Stop the proxy.
8. Copy `checkFiles` from `suiteDir` into `work`. The agent never sees these files.
9. Run `check.command` with its own timeout.
10. Delete the run directory unless `keepWorkdir` is set.

Outcomes: `solved` when the check exits 0; `failed` when it exits nonzero; `timeout` when OpenCode timed out; `error` when clone, setup or spawn failed. `requestErrors` counts records with `status >= 400` or `completed === false`.

- [ ] **Step 1: Capture the OpenCode event fixture.** Extend `fake` with `--scenario tool-capture`. Request 0 answers with a `read` tool call whose `path` is `README.md`. Request 1 answers with a `read` of `missing-file.txt`. Request 2 answers "done". The scenario prints the tool names offered in request 0. With the OpenCode version the owner pins (Task 8 records it), write the config from `opencodeConfig` pointing at the fake, into a throwaway directory containing a `README.md`. Run `opencode run --standalone --format json --auto --model strata-bench/fake-model "read the readme"` and save stdout. Replace every absolute path with `<WORKDIR>` and save the result as `bench/test/fixtures/opencode-run-events.ndjson`. Note the OpenCode version in the first line of the commit message body. If the events do not show a tool call's failure, stop and report to the owner. Do not infer failures from text.

- [ ] **Step 2: Write the failing tests**

```ts
test("suite schema rejects duplicate ids, bad ids and short commits", () => {});
test("countToolCalls reads the captured fixture", async () => {
  const lines = (await Bun.file("bench/test/fixtures/opencode-run-events.ndjson").text()).split("\n");
  expect(countToolCalls(lines)).toEqual({ calls: 2, failures: 1 });
  expect(countToolCalls(["not json", ""])).toEqual({ calls: 0, failures: 0 });
});
test("opencodeArgs uses standalone, json, auto and the bench provider", () => {});
test("opencodeConfig sets limits and denies web, questions and outside folders", () => {});
test("realSpawner reports a timeout", async () => {
  // [process.execPath, "-e", "await Bun.sleep(5000)"], timeoutMs 200 → timedOut true
});
// runner.test.ts: a temporary git repo with one commit; a fake spawner that, for the opencode command,
// checks .opencode/opencode.json exists, sends two chat requests to the proxy URL from that config,
// replays the fixture lines, and writes the "fix" file; for the check command it exits 0 when the fix
// and the check file are both present
test("solved run: config written and git-excluded, records counted, check files copied after the agent", async () => {
  // outcome "solved", requests 2, toolCalls 2, toolFailures 1; the check file was absent while the agent ran
});
test("timeout run kills the agent and reports timeout", async () => {});
test("workdir is deleted unless keepWorkdir", async () => {});
test("result contains neither the prompt nor any temporary path", async () => {
  // prompt "IRLMARK-PROMPT-91c2" → JSON.stringify(result) excludes it and excludes ctx.tmpRoot
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `bun test bench/test/task-schema.test.ts bench/test/opencode-events.test.ts bench/test/spawn.test.ts bench/test/runner.test.ts`
Expected: FAIL.

- [ ] **Step 4: Implement** the modules. `realSpawner` uses `Bun.spawn` with piped stdout split into lines. On timeout it kills the whole process tree: `taskkill /PID <pid> /T /F` on Windows, `proc.kill("SIGKILL")` elsewhere (developer machines run only fakes). `countToolCalls` matches the event shape seen in the fixture. `bench/examples/suite.example.json` describes one task against a repository that the test creates. Its `repo` field holds a placeholder, `<path-to-local-clone>`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `bun test bench && bun run typecheck`
Expected: PASS.

- [ ] **Step 6: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add benchmark task runner driving OpenCode through the recording proxy"`.

---

### Task 7: Gate summary and stability session (code)

**Files:**
- Create: `bench/src/report/summary.ts`, `bench/src/report/markdown.ts`, `bench/src/tasks/soak.ts`, `bench/src/commands/summarize.ts`, `bench/src/commands/soak.ts`
- Modify: `bench/src/cli.ts`
- Test: `bench/test/summary.test.ts`, `bench/test/soak.test.ts`

**Interfaces:**
- Consumes: `TaskRunResult`, `runSuite`, `RunContext` (Task 6); `LatencyResult` (Task 5); `StrataClient.health` (Task 4).
- Produces:
  - `interface GateConfig { passFraction: number; maxTtftS: number; latencyTokens: number }`; `const DEFAULT_GATE: GateConfig = { passFraction: 0.6, maxTtftS: 10, latencyTokens: 30000 }`
  - `interface ModelSummary { modelId: string; tasks: number; solved: number; required: number; toolCalls: number; toolFailures: number; ttftMedianS: number | null; decodeTpsMedian: number | null; latency: LatencyResult | null; passesGate: boolean; reasons: string[] }`
  - `function summarize(input: { results: TaskRunResult[]; latency: Record<string, LatencyResult>; gate: GateConfig }): { models: ModelSummary[]; leader: string | null }`
  - `function renderSummaryMarkdown(s: { models: ModelSummary[]; leader: string | null }): string`
  - `interface SoakResult { modelId: string; hours: number; suiteRuns: number; requests: number; requestErrors: number; maxGapS: number | null; healthFailures: number; pass: boolean; reasons: string[] }`
  - `function runSoak(suite: BenchSuite, ctx: RunContext, client: StrataClient, opts: { hours: number; healthEveryS: number; stallLimitS: number }): Promise<SoakResult>`
  - Commands: `summarize --tasks <file.json>... --latency <modelId>=<file.json>... --out <file.md>`; `soak --suite <path> --model-id <slug> --hours 4 ...` (the `run` options plus `--hours`).

Rules (Assumptions P0-05, P0-06, P0-07):
- `required = ceil(passFraction × tasks)`, which is 6 for 10 tasks. `passesGate = solved >= required && latency !== null && latency.pass`.
- Reasons use exactly these forms: `solved <s> of <n>, needs <required>`, `latency probe missing`, `latency run <i>: first token after <t> s, limit <limit> s`, `latency run <i>: invalid (prompt <p> tokens, cached <c>)`.
- `leader` is chosen among passing models: most solved, then highest `decodeTpsMedian`, then lowest `latency.worstTtftS`. It is `null` when no model passes.
- Markdown header row, exactly: `| Model | Solved | Tool calls failed | Median first token (s) | Median decode tok/s | 30k first token, worst (s) | Gate |`.
- The soak repeats `runSuite` until `hours` have passed. It calls `client.health()` every `healthEveryS` seconds (default 30). `pass = requestErrors === 0 && healthFailures === 0 && (maxGapS ?? 0) <= stallLimitS`, with `stallLimitS` defaulting to 120.

- [ ] **Step 1: Write the failing tests**

```ts
const lat = (worst: number) => judgeLatency([0, 1, 2].map(() => ({ promptTokens: 30000, cachedTokens: 0, ttftS: worst, firstAnswerS: worst, valid: true })), { targetTokens: 30000, limitS: 10 });
test("gate passes 7/10 under the latency limit, fails 9/10 over it, picks the leader by solved count", () => {
  // A: 7 solved, worst 6.2 → passes; B: 9 solved, worst 12.4 → fails with "latency run 1: first token after 12.4 s, limit 10 s"
  // C: 6 solved, worst 4.0 → passes; leader "A"
});
test("required rounds up: 9 tasks need 6", () => {});
test("ties on solved break on decode speed, then on worst latency", () => {});
test("no passing model gives leader null and a reason per model", () => {});
test("missing latency fails with 'latency probe missing'", () => {});
test("markdown has the exact header row", () => {});
test("soak fails on a stall over the limit and on a health failure", async () => {
  // fake spawner producing records with maxGapS 130 → pass false; client.health false once → healthFailures 1
});
test("soak stops after the requested hours on the fake clock", async () => {});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/summary.test.ts bench/test/soak.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `summary.ts`, `markdown.ts`, `soak.ts` and the two commands. Numbers are rounded to one decimal in Markdown only. The JSON keeps full precision.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add gate summary, model ranking and stability session"`.

---

### Task 8: Workstation preparation (runbook)

**Files:**
- Create: `docs/results/phase-0-workstation.md`

**Interfaces:**
- Consumes: the toolkit from Tasks 1 to 7.
- Produces: pinned versions and checksums; a Strata profile that applies section 7.1; the facts that later tasks reference. The results file records every item below under `Observations`.

Strata facts used here (Strata `docs/`, version 0.2.23 documentation, verified 2026-11-29):
- Install: `TERMINAL_LAUNCH.md` gives `irm -TimeoutSec 120 https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex`. No administrator rights are needed, and `strata` goes on the PATH. The documentation states no versioned installer URL and no checksum.
- Serve: `TERMINAL.md` gives `strata serve --profile <profile.json> --port <n>`, with `--offline`, `--ready-file ABSOLUTE_PATH` and `--shutdown-timeout`. Profile keys are set with `strata profile set NAME KEY=VALUE` and include `host`, `port`, `parallel`, `offline`.
- API key: `DETAILS.md` (Network access) gives `"api_key"` in the config, `--api-key` at setup, or the `STRATA_API_KEY` environment variable.
- `api_monitor` is off by default, and its endpoints then answer 404 (`DETAILS.md`, API request monitor). Session files exist only with `--slot-save-path` or `"slot_save_path"`.
- Conversation cache (`DETAILS.md`): parked conversations live in host RAM by default. `--conversation-spill-persist` is opt-in. Its default is described as "a per-process folder removed when the engine ends", which suggests that an SSD tier may write to disk during a normal run.
- `STRATA_UPDATE_CHECK=0` turns off the launch monitor's daily feed check (`SAFETY.md`). `strata serve` never downloads.
- Context size is chosen at setup (`--context`, 8K to 262K; `DETAILS.md`, `TERMINAL_LAUNCH.md`).

- [ ] **Step 1: Record the machine.** In an elevated PowerShell, record the following in the results file:
  - `(Get-CimInstance Win32_OperatingSystem).Version`
  - the driver line from `nvidia-smi`
  - `(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory`
  - free disk space from `Get-PSDrive -PSProvider FileSystem`
  - `Get-LocalUser | Where-Object Enabled`: write only the number of enabled accounts and whether any account other than the owner's is in `Administrators` (sections 2 and 13.2). Never write account names.

- [ ] **Step 2: Pin and install Strata's terminal installation.** Pick the latest release. On the releases page, find whether a versioned `install.ps1` exists for that tag. Download it to a file with `Invoke-WebRequest -OutFile`, read it, and record `Get-FileHash -Algorithm SHA256`. Then run it from the file. Record `strata --version`. If only the `latest` URL exists, record the installer hash and the installed version, and note that pinning relies on not updating (`strata update` is never run). Record this as a consequence for section 7.1.

- [ ] **Step 3: Stop the desktop application's server and its start at login,** in the desktop app's settings. Record which settings were changed. Confirm with `Get-NetTCPConnection -LocalPort 8080 -State Listen` that nothing listens on 8080.

- [ ] **Step 4: Create the API key.** In PowerShell 7: `$k = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))`. Find, with `strata config show` and the profile file, whether `strata serve` reads `"api_key"` from the run config or only `STRATA_API_KEY`. Store the key there in a file readable only by the owner (`icacls <file> /inheritance:r /grant:r "<owner>:R"`). The key never goes into the repository, a results file or a command-line argument. For toolkit runs, set `$env:STRATA_API_KEY` in the session only.

- [ ] **Step 5: Apply section 7.1 to the profile and verify each line.** Use host `127.0.0.1`, port `8080`, `parallel` 1, `offline` true. Set no `slot_save_path`, no `--conversation-spill-persist` and no `api_monitor`. Set no tunnel, MCP server or web search. Set `STRATA_UPDATE_CHECK=0` as a machine environment variable. Start a small model in the foreground with `strata serve --profile <profile> --port 8080 --offline`, then verify:
  - `curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:8080/api-monitor` gives `404`
  - a chat request without the key is refused
  - `Get-NetTCPConnection -LocalPort 8080 -State Listen` shows only `127.0.0.1`

  Write one table row per setting: the value and how it is set.

- [ ] **Step 6: Find out whether the conversation cache writes to disk by default.** While a model serves and after three different long requests (for example `bun run bench latency --runs 3`), look for a `conversation-spill` folder under Strata's data folder and the runtime state folder (`STRATA_RUNTIME_DIR` or the defaults named in `TERMINAL.md`). Record whether files exist, their total size, whether they vanish when the engine stops, and which option disables the tier (try `--conversation-cache-mib 0` only if a folder is found). This decides whether section 7.1's "Conversation spill … Not enabled" holds by default. Task 17 depends on the answer.

- [ ] **Step 7: Install the client toolchain.**
  - Install Bun at the version in `package.json` `packageManager`, git, and OpenCode at a pinned version (the latest release today, which this phase uses as the stand-in for the fork; Assumption P0-01). Record each version and the OpenCode installer's SHA-256.
  - Create a standard (non-administrator) local account for benchmark runs (Assumption P0-02). The agent's shell commands then cannot change system settings. Under that account, set OpenCode's global `update` to `"disable"` (docs/config), and record which folders `opencode debug paths` lists, as paths relative to `%USERPROFILE%`.
  - Clone this repository there. `bun install --frozen-lockfile && bun test` must pass.
  - Re-check the OpenCode facts listed in Task 6 against the pinned version: `opencode run --help`, `opencode --version`, and that `@opencode/ai/providers/openai-compatible` loads. Record any difference and stop if one breaks Task 6's assumptions.

- [ ] **Step 8: Smoke check.** With the small model serving, `bun run bench usage --out docs/results/data/phase-0-smoke-usage.json` must show `streamIncludeUsage.usage: true`. The proxy depends on it. Stop the model.

- [ ] **Step 9: Review and commit.** Reviewer checks: no account names, key or private path in the file. Then `git add docs/results && git commit -m "Record workstation preparation for Phase 0"`.

---

### Task 9: V-10 model benchmark and gate (runbook)

**Files:**
- Create: `docs/results/v-10-model-benchmark.md`, `docs/results/data/v-10-<modelId>-tasks.json`, `docs/results/data/v-10-<modelId>-latency.json`, `docs/results/data/v-10-soak.json`
- Owner-private, outside the repository: the task suite JSON, the task repositories, and the hidden check files (Assumption P0-03).

**Interfaces:**
- Consumes: `bench run`, `bench latency`, `bench summarize`, `bench soak` (Tasks 5 to 7); the workstation from Task 8.
- Produces: the gate verdict and the chosen model, which Tasks 10 to 18 use as "the chosen model".

Criterion (section 16, V-10): "A model passes the gate and is chosen (Q-03)." Gate (section 7.3): 6 of 10 solved and replies that start within 10 seconds on a 30,000-token conversation (P0-04, P0-05). Selection: "tasks solved first, then by speed" (P0-06).

- [ ] **Step 1: List the candidates.** From Strata's `docs/MODELS.md` at the pinned version and `strata models list --output json`, list each family in section 7.3 with its sizes: Qwen3.8-Flash-Next (with Coder), Qwen3.6-35B-A3B, Ornith-1.5-35B-A3B, Inkling 2 Mini, Hy4-Flash. Check each size's stated memory against 64 GB of system memory and 32 GB of video memory, using the rule that `MODELS.md` gives for that family (for example "RAM is at least the experts plus about 10 GB"). Record a table: family, size, stated requirement, kept or excluded, reason. Keep the largest size that fits for each family, plus the coding build where one exists. Show the list to the owner before downloading.

- [ ] **Step 2: Build the task suite.** Pick about ten real tasks from IRL repositories (bug fixes, small features, tests), following section 7.3 step 1. Write `suite.json` in a private folder, with `bench/examples/suite.example.json` as the model. For each task, confirm two things before any model runs: the check fails at `commit`, and it passes when the owner's reference fix is applied. A task whose check cannot fail measures nothing. Name tasks `T01` to `T10`.

- [ ] **Step 3: For each kept candidate, find the largest context that fits** (P0-08). Set up the model with `--context` at 64k, then 128k, 192k and 262k, while it still starts. At each size, start Strata with the Task 8 profile and run `bun run bench latency --target-tokens <90% of the context> --runs 1`. The largest size that starts and answers without an out-of-memory error is the model's context. Record it. Strata keeps experts in system memory and pages when video memory runs short (`docs/TROUBLESHOOTING.md`), so also record decode tokens per second at each size.

- [ ] **Step 4: Run the gate latency probe for the candidate** at its chosen context. Restart Strata first. Run `bun run bench latency --target-tokens 30000 --runs 3 --limit-s 10 --out docs/results/data/v-10-<modelId>-latency.json`.

- [ ] **Step 5: Run the suite for the candidate.** Under the benchmark account, run `bun run bench run --suite <private>/suite.json --model-id <modelId> --context-tokens <context> --output-tokens <cap> --opencode <path-to-opencode> --out docs/results/data/v-10-<modelId>-tasks.json`. `<cap>` is the output cap Strata reports for the model, or 32768 if it reports none. Restart Strata between candidates.

- [ ] **Step 6: Summarize and decide.** Run `bun run bench summarize --tasks docs/results/data/v-10-*-tasks.json --latency <modelId>=<file>... --out <tmp>.md` and paste the table into the results file.
  - **If no model passes:** record the verdict as Fail and stop Phase 0 here. Section 7.3 says the project stops and reconsiders the model or the engine. Tasks 10 to 17 are not run, and Task 18 records the outcome.

- [ ] **Step 7: Stability session for the leader** (section 7.3 step 4, P0-07). Run `bun run bench soak --suite <private>/suite.json --model-id <leader> --hours 4 ... --out docs/results/data/v-10-soak.json`. Also record Strata's process start time before and after (`(Get-Process strata*).StartTime`), so a silent restart shows. A failed soak means the leader is not chosen. Run the next passing model's soak.

- [ ] **Step 8: Write the results file.** Include the candidates table, the contexts, the summary table, the soak result, and the proposed answer to Q-03 with the model ID, size, context and Strata settings. Delete any leftover task working folders. Under `Consequences`, propose: Q-03 resolved; D-22 and D-31 confirmed or changed; section 7.3 updated with the measured rate in place of the "for scale only" figure.

- [ ] **Step 9: Review and commit.** Reviewer checks: no prompt, repository name or private path appears in any data file (`rg -n "<one task prompt fragment>" docs/results` finds nothing). Then `git add docs/results && git commit -m "Record V-10 model benchmark and gate result"`.

---

### Task 10: Runtime stand-in for V-13 (code)

**Files:**
- Create: `bench/src/standin/standin.ts`, `bench/src/standin/report.ts`, `bench/src/standin/main.ts`, `bench/src/commands/standin-report.ts`
- Modify: `bench/src/cli.ts`
- Test: `bench/test/standin.test.ts`, `bench/test/standin-report.test.ts`

**Interfaces:**
- Consumes: `startFakeModelServer` (Task 2), `measureChatStream` (Task 3).
- Produces:
  - `interface WallClock { nowMs(): number }` (epoch milliseconds)
  - `interface StandInOptions { dbPath: string; requestIntervalMs: number; heartbeatMs: number; sampleMs: number; retainRequestsMs: number; clock: WallClock; memory: () => { rss: number; heapUsed: number }; osUptimeS: () => number }`
  - `interface StartRecord { startedAtMs: number; prevHeartbeatMs: number | null; downtimeS: number | null; kind: "first" | "restart" | "reboot" }`
  - `class StandIn { constructor(opts: StandInOptions); open(): StartRecord; heartbeat(): void; sample(): void; fireRequest(): Promise<void>; prune(): void; start(): Promise<void>; stop(): Promise<void> }`
  - `interface StandInReport { spanDays: number; starts: number; restarts: number; reboots: number; day1MedianRssMB: number | null; lastDayMedianRssMB: number | null; growthPct: number | null; requests: number; pass: boolean; reasons: string[] }`
  - `function standInReport(dbPath: string, opts: { minDays: number; maxGrowthPct: number; warmupMs: number }): StandInReport`
  - `main.ts` arguments: `--db <path>` (required). Defaults: `requestIntervalMs` 5000, `heartbeatMs` 5000, `sampleMs` 60000, `retainRequestsMs` 24 h, prune hourly.
  - Command: `standin-report --db <path> [--min-days 7] [--max-growth-pct 10] --out <file.json>`

The stand-in exercises what the control service will rely on (section 14 names it the reason for V-13): `Bun.serve` on loopback, a streaming `fetch` proxy, `bun:sqlite` in write-ahead mode with one writer, a heartbeat every few seconds (section 4.5), and long-lived timers. `start()` launches an in-process fake upstream (`chunkCount` 50, `chunkDelayMs` 20) and its own server, which proxies `POST /v1/chat/completions` to the upstream. Every `requestIntervalMs` it fires a request with about 4 KB of synthetic messages at its own server and consumes the stream. Tables: `starts(started_at_ms, os_uptime_s, prev_heartbeat_ms, downtime_s, kind)`, `heartbeat(id = 1, at_ms)`, `samples(at_ms, rss, heap_used)`, `requests(at_ms, total_ms, ok)`. Request bodies are never stored. Start classification: no previous heartbeat means `first`; `osUptimeS() < downtimeS` (the OS booted after the last heartbeat) means `reboot`; anything else means `restart`. Report windows: day 1 is `[first start + warmupMs, + 24 h]`; the last day is the 24 h ending at the last sample; `growthPct = (last - day1) / day1 × 100`. `pass = spanDays >= minDays && restarts === 0 && growthPct !== null && growthPct <= maxGrowthPct` (P0-10).

- [ ] **Step 1: Write the failing tests** (temporary database per test, `FakeClock`-style `WallClock`)

```ts
test("first open records kind first and turns on WAL", () => {
  // open() → kind "first"; db.query("PRAGMA journal_mode").get() → { journal_mode: "wal" }
});
test("reopen after a kill is a restart with the measured downtime", () => {
  // heartbeat at t; reopen at t + 120000 with osUptimeS 1e6 → kind "restart", downtimeS 120
});
test("reopen after a reboot is classified as a reboot", () => { /* osUptimeS 30 < downtime 120 → "reboot" */ });
test("fireRequest stores timing only", async () => {
  // a marker in the synthetic messages → requests row exists; the database file bytes do not contain the marker
});
test("prune removes request rows older than the retention", () => {});
test("report passes a 7.2-day run with 5% growth and no restarts", () => {});
test("report fails on 15% growth, on a restart and on a short span, with one reason each", () => {});
test("reboots do not fail the report", () => {});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/standin.test.ts bench/test/standin-report.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the modules. `start()` wires real `setInterval` timers to `heartbeat`, `sample`, `fireRequest` and `prune`. Tests call those methods directly.

- [ ] **Step 4: Run the tests and a compile check**

Run: `bun test bench && bun run typecheck && bun build --compile bench/src/standin/main.ts --outfile <tmp>/irl-standin`
Expected: PASS, and the build produces an executable.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add runtime stand-in and report for the V-13 soak"`.

---

### Task 11: V-13 week on Windows, with a V-14 precursor (runbook)

**Files:**
- Create: `docs/results/v-13-runtime-week.md`, `docs/results/data/v-13-report.json`, `docs/results/data/v-13-report-after-kill.json`

**Interfaces:**
- Consumes: `bench/src/standin/main.ts`, `bench standin-report` (Task 10).
- Produces: the V-13 verdict on the runtime, and evidence for the heartbeat mechanism of section 4.5.

Criterion (section 16, V-13): "No crash and no memory growth." Made measurable by P0-10. The control service does not exist yet, so this run tests the runtime through a stand-in (see Closing notes).

- [ ] **Step 1: Build the executable on the workstation.** `bun build --compile --target=bun-windows-x64 bench/src/standin/main.ts --outfile <C:\irl-bench>\irl-standin.exe`. Record its SHA-256 and `bun --version`.

- [ ] **Step 2: Create a standard local account** for the stand-in, and grant it modify rights on `<C:\irl-bench>\data` only.

- [ ] **Step 3: Register the scheduled task**

```powershell
$cred = Get-Credential   # the stand-in account
$action = New-ScheduledTaskAction -Execute "<C:\irl-bench>\irl-standin.exe" -Argument "--db <C:\irl-bench>\data\standin.db"
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Register-ScheduledTask -TaskName "IRL stand-in" -Action $action -Trigger $trigger -Settings $settings -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Limited
Start-ScheduledTask -TaskName "IRL stand-in"
```

Confirm that the process runs under that account: `Get-Process irl-standin -IncludeUserName`.

- [ ] **Step 4: Leave it for at least seven days.** Other Phase 0 tests continue meanwhile. Reboots, including the one in Task 12, are recorded as reboots and do not fail the test.

- [ ] **Step 5: Report.** `bun run bench standin-report --db <C:\irl-bench>\data\standin.db --out docs/results/data/v-13-report.json`.

- [ ] **Step 6: V-14 precursor (this is not V-14).** While the stand-in runs, kill it with `Stop-Process -Id (Get-Process irl-standin).Id -Force`. Note the time. Wait until the task restarts it (within about a minute; check `Get-ScheduledTaskInfo`). Then run `standin-report --out docs/results/data/v-13-report-after-kill.json`. Expected: exactly one more `restart` start, a `downtimeS` that matches the observed gap within one heartbeat interval, and a database that opens without error. Record the result as evidence that a heartbeat-based outage measure (section 4.5, S-22) works with `bun:sqlite` under a hard kill.

- [ ] **Step 7: Stop and remove the task** (`Unregister-ScheduledTask -TaskName "IRL stand-in"`), and delete the account and the data folder.

- [ ] **Step 8: Write the results file.** The verdict comes from `v-13-report.json` (the pre-kill report). Under `Consequences`, propose: section 14 "Runtime" moves from Proposed toward Confirmed if the test passed, and V-13 is repeated on the real service at the end of Phase 1 (Closing notes).

- [ ] **Step 9: Review and commit.** `git add docs/results && git commit -m "Record V-13 runtime week and V-14 precursor"`.

---

### Task 12: V-02 Strata at boot with no one logged in (runbook)

**Files:**
- Create: `docs/results/v-02-strata-boot-start.md`

**Interfaces:**
- Consumes: the chosen model and profile (Tasks 8 and 9); `bench usage`.
- Produces: the account Strata runs as and the privileges it needs. Section 13.1 says "Decided after V-02". Tasks 13, 15 and 17 use this setup.

Criterion (section 16, V-02): "The model answers after a cold restart, and the privileges it needs are documented."

- [ ] **Step 1: Prepare a dedicated standard local account for Strata** (Assumption P0-18). Find where the terminal installation put `strata.exe` (`(Get-Command strata).Source`) and where the model files and profile are. If they sit in the owner's profile, record that fact, then grant the Strata account read and execute rights on exactly those folders. If Strata must be reinstalled elsewhere, record that instead. Grant it read rights on the API key file. Record every grant as a table row: path pattern relative to `%USERPROFILE%` or `%ProgramData%`, and the right granted.

- [ ] **Step 2: Register the task**

```powershell
$cred = Get-Credential   # the Strata account
$action = New-ScheduledTaskAction -Execute "<path-to-strata.exe>" -Argument "serve --profile <profile> --port 8080 --offline --ready-file <C:\ProgramData\irl-agent>\strata-ready.json"
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Register-ScheduledTask -TaskName "IRL Strata" -Action $action -Trigger $trigger -Settings $settings -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Limited
```

Set `STRATA_UPDATE_CHECK=0` and, if Task 8 found the key is read from the environment, `STRATA_API_KEY`, for that account only. Do not put the key in the task arguments, because they are visible to other processes.

- [ ] **Step 3: Cold restart.** Run `shutdown /r /t 0`. Do not log in for at least 10 minutes after the machine is back.

- [ ] **Step 4: Check after logging in.**
  - `Get-Item <C:\ProgramData\irl-agent>\strata-ready.json | Select LastWriteTime` must be earlier than the logon time shown by `query user`. That shows Strata was ready with no one logged in.
  - `Get-Process strata* -IncludeUserName` shows the Strata account.
  - `bun run bench usage --out docs/results/data/v-02-usage.json` answers.
  - `nvidia-smi` shows the process using the GPU.

- [ ] **Step 5: If it fails,** record the error (Task Scheduler history, and the engine log `strata-<model>.log` named in `docs/TROUBLESHOOTING.md`). Then repeat Steps 2 to 4 with the owner's account and "run whether user is logged on or not". Record which configuration worked. Running as an administrator is the last resort and needs the owner's explicit decision, recorded with its reason (section 12.3: "Strata's privileges on Windows are checked in V-02").

- [ ] **Step 6: Write the results file.** Record the account type, whether it is an administrator, the rights granted ("Log on as a batch job" is granted by Task Scheduler at registration; confirm it with `secpol.msc`), file grants, GPU access in a non-interactive session, and the time from boot to ready. Under `Consequences`, propose section 13.1's "Runs as" value for Strata.

- [ ] **Step 7: Review and commit.** `git add docs/results && git commit -m "Record V-02 Strata start at boot"`.

---

### Task 13: V-03 token counts and V-04 cancellation (runbook)

**Files:**
- Create: `docs/results/v-03-token-counts.md`, `docs/results/v-04-cancel-mid-reply.md`, `docs/results/data/v-03-usage.json`, `docs/results/data/v-04-cancel-stream.json`, `docs/results/data/v-04-cancel-plain.json`

**Interfaces:**
- Consumes: `bench usage`, `bench cancel` (Task 4); Strata as set up by Task 12, serving the chosen model.
- Produces: how the gateway obtains token counts (section 7.2, 11.2) and the evidence that a closed connection stops generation (section 7.2).

Criteria (section 16): V-03 "Counts are present on streamed and plain replies, or a fallback is chosen." V-04 "Strata stops generating within a few seconds" (5 s, P0-09). Strata's `DETAILS.md` states: "Closing the connection or pressing stop in your app stops the model."

- [ ] **Step 1: V-03.** Run `bun run bench usage --out docs/results/data/v-03-usage.json`. Record, for plain, streamed with `include_usage`, and streamed without it: whether `usage` and `timings` are present, and the token counts. Also record which reasoning field name appeared.
  - **If usage is missing on streamed replies without the option,** choose the fallback: the gateway sets `stream_options.include_usage` itself, as the bench proxy does (P0-17). Record the choice for the owner's approval.

- [ ] **Step 2: V-04 streamed.** Run `bun run bench cancel --runs 5 --limit-s 5 --out docs/results/data/v-04-cancel-stream.json`. While it runs, watch `strata monitor` (the Monitor view) and confirm that its active-request count matches the probe's readings of `/v1/telemetry` `work.active`.

- [ ] **Step 3: V-04 plain.** Run `bun run bench cancel --non-stream --runs 5 --limit-s 5 --out docs/results/data/v-04-cancel-plain.json`. Non-streamed requests are covered because OpenCode's helper calls may use them. If plain requests do not stop, record it. The gateway then needs to stream upstream even for plain client requests, which is a consequence for section 7.2.

- [ ] **Step 4: Write both results files.** Under `Consequences`, propose the token-count source for section 7.2 and 11.2, and the stall and cancel behaviour.

- [ ] **Step 5: Review and commit.** `git add docs/results && git commit -m "Record V-03 token counts and V-04 cancellation"`.

---

### Task 14: V-05 the `machine_busy` reply (runbook)

**Files:**
- Create: `docs/results/v-05-machine-busy.md`
- Owner-private, outside the repository: a throwaway plugin folder.

**Interfaces:**
- Consumes: `bench fake --busy-status <n>` (Task 4); `opencodeConfig` (Task 6); the pinned OpenCode (Task 8).
- Produces: the HTTP status that carries `machine_busy` (section 7.2: "settled by test V-05"), and whether a plugin can intercept it.

Criterion (section 16, V-05): "The status code that gives the cleanest result is chosen, and the plugin can intercept it." This test needs no GPU. It runs on the workstation or on the owner's laptop.

OpenCode facts (docs/build/plugins/server, verified 2026-11-29; confirm at the pinned version):
- A plugin is defined with `Plugin.define({ id, async setup(ctx) { ... } })` from `@opencode/plugin` and loaded through `plugins` in `opencode.jsonc`.
- The hook `ctx.session.hook("retry", (event) => ...)` receives `event.error.status` and `event.attempt`, and can set `event.decision = { retry: false }`.
- `ctx.session.hook("http.response", (event) => ...)` receives `event.response`, including its status.
- The docs say a timed-out request is retried up to three times. They say nothing about 429 or 503 (docs/providers).

- [ ] **Step 1: Without a plugin.** For each candidate status in 409, 423, 429 and 503 (P0-11):
  1. Run `bun run bench fake --busy-status <n> --port 8090`.
  2. In a throwaway folder, write `.opencode/opencode.json` from `opencodeConfig({ proxyUrl: "http://127.0.0.1:8090", modelId: "fake-model", contextTokens: 32768, outputTokens: 4096 })`.
  3. Run `opencode run --standalone --model strata-bench/fake-model "hello"`.
  4. Record: requests the fake counted, seconds until OpenCode gave up, the exit code, and whether the envelope's `message` text was shown.
  5. Repeat once in the TUI (`opencode` in that folder) and record what the person sees.

- [ ] **Step 2: With a throwaway plugin.** In a private folder outside the repository, write a plugin that:
  - logs `retry` events' `error.status` and `attempt` to the console;
  - sets `decision = { retry: false }` when the status is the busy candidate;
  - in `http.response`, clones the response and logs whether its JSON `error.code` is `machine_busy`.

  Load it through `plugins` in the throwaway project's config. Repeat Step 1 for each status. Record whether each hook fired, whether the plugin read the code, and whether retries stopped. The plugin is not committed. Its role ends with this test, and the real plugin is designed in Phase 3.

- [ ] **Step 3: Choose the status.** Use this rule (P0-11):
  1. Keep only statuses where the plugin sees both the status and the `machine_busy` code, and can stop retries.
  2. Among those, prefer the one that, without the plugin, leads to the fewest automatic retries and shows the message.
  3. If several remain tied, choose 409.

  Record the choice for the owner's approval.

- [ ] **Step 4: Write the results file.** Include a table per status, with and without the plugin. Under `Consequences`: section 7.2's status, and any source patch needed, which goes to Q-19 and `PATCHES.md` if no status works through the plugin API (section 9.2).

- [ ] **Step 5: Review and commit.** `git add docs/results && git commit -m "Record V-05 machine_busy status and plugin interception"`.

---

### Task 15: V-18 alternating two long sessions (runbook)

**Files:**
- Create: `docs/results/v-18-change-of-holder.md`, `docs/results/data/v-18-default.json`, `docs/results/data/v-18-no-parking.json`

**Interfaces:**
- Consumes: `bench alternate` (Task 5); Strata as set up by Task 12.
- Produces: the measured delay after a change of holder (section 4.2), which informs the 15-minute turn setting (D-30).

Criterion (section 16, V-18): "Answers stay correct after every change of holder, and the added delay on the first request after a change is measured and recorded." No turns exist yet, so a change of holder is simulated at the engine, where its cost arises. Each request carries its whole conversation (section 4.2), and Strata does not know which client sent it.

Strata fact (`DETAILS.md`, Conversation cache): conversations can be parked in host RAM, so "alternating requests … reuse their prompts". The default budget is 40% of the RAM left after loading, at most 8192 MiB, and `--conversation-cache-mib 0` turns it off. The spec expects a full re-read after a change; this run measures whether that holds.

- [ ] **Step 1: Default settings.** Run `bun run bench alternate --target-tokens 30000 --switches 6 --out docs/results/data/v-18-default.json`. Record the Strata conversation-cache settings in effect (from the engine log's startup line).

- [ ] **Step 2: Parking off (for information).** Restart Strata with `--conversation-cache-mib 0` added for this run only. Run the same command with `--out docs/results/data/v-18-no-parking.json`. Restore the profile afterwards. This run shows the worst case.

- [ ] **Step 3: Write the results file.** Include `allCorrect`, the median same and switch first-token times, the added delay, and `cachedTokens` on switch steps. Under `Consequences`: section 4.2's sentence about re-reading, and whether the turn length (S-08, D-30) needs revisiting.

- [ ] **Step 4: Review and commit.** `git add docs/results && git commit -m "Record V-18 change-of-holder delay"`.

---

### Task 16: Marker probe and disk scanner for V-15 (code)

**Files:**
- Create: `bench/src/markers/markers.ts`, `bench/src/markers/scan.ts`, `bench/src/commands/markers.ts`, `bench/src/commands/scan.ts`
- Modify: `bench/src/cli.ts`
- Test: `bench/test/markers.test.ts`, `bench/test/scan.test.ts`

**Interfaces:**
- Consumes: `StrataClient` (Task 4), `buildConversation` (Task 5), `startFakeModelServer` (Task 2, tests).
- Produces:
  - `function markerFor(seed: string, index: number): string`. The result is `"IRLMK"` followed by the first 20 uppercase hex characters of HMAC-SHA256(seed, String(index)).
  - `function markerPatterns(marker: string): { utf8: Uint8Array; utf16le: Uint8Array }`
  - `type MarkerPath = "plain" | "stream" | "stream-aborted" | "plain-aborted" | "long"`
  - `interface MarkerSendResult { sent: { index: number; path: MarkerPath; status: number | null }[] }`
  - `function sendMarkers(client: StrataClient, opts: { seed: string; perPath: number }): Promise<MarkerSendResult>`. Markers are numbered from 0, in path order.
  - `interface ScanFs { readdir(dir: string): Promise<{ name: string; isDirectory: boolean; isFile: boolean; isSymbolicLink: boolean }[]>; stat(path: string): Promise<{ mtimeMs: number; size: number }>; read(path: string, chunkBytes: number, onChunk: (b: Uint8Array) => void): Promise<void> }`; `const nodeScanFs: ScanFs`
  - `interface ScanHit { path: string; markerIndex: number; encoding: "utf8" | "utf16le" }`
  - `interface ScanResult { since: string; roots: string[]; filesScanned: number; bytesScanned: number; skipped: number; hits: ScanHit[] }`
  - `function scanForMarkers(opts: { roots: string[]; since: Date; markers: string[]; chunkBytes?: number; fs?: ScanFs; onSkip?: (path: string, reason: string) => void; sanitize: (p: string) => string }): Promise<ScanResult>`
  - `function sanitizePath(p: string, env: { USERPROFILE?: string; USERNAME?: string; HOME?: string; USER?: string }): string`
  - Commands: `markers --seed-env BENCH_MARKER_SEED [--per-path 4] --out <file>`; `scan --seed-env BENCH_MARKER_SEED --count <n> --since <ISO> --root <dir>... --out <file>`. The seed must be at least 16 characters. It is read from the environment only and never printed or written.

Rules:
- Markers are derived, never stored. The scan regenerates them from the seed, so no marker list exists on disk to be found.
- `long` embeds the marker in a conversation of about 20,000 tokens, to reach the conversation cache.
- The aborted paths close the connection after the first chunk.
- The scanner never follows symbolic links or directory junctions. On Windows, `lstat` reports a junction as a symbolic link.
- It skips files with `mtimeMs < since`.
- It reads in chunks and carries over the last `maxPatternLength - 1` bytes, so a marker split across two chunks is still found.
- A file it cannot open or read counts as skipped. Its path goes to `onSkip` (the console) and never into the result.
- Hit paths pass through `sanitize`. `sanitizePath` replaces the user-profile prefix with `%USERPROFILE%` (or `$HOME`) and any other occurrence of the user name with `%USERNAME%`, case-insensitively.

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
test("sendMarkers covers every path and its result holds no marker", async () => {
  // fake server; perPath 1 → 5 entries, one per MarkerPath; JSON.stringify(result) contains no markerFor(seed, i)
});
test("scan finds a marker split across a chunk boundary, in both encodings", async () => {
  // temp dir: a.bin has the utf8 marker starting at byte 5, chunkBytes 8; b.bin has the utf16le marker → two hits
});
test("scan ignores files older than since", async () => { /* utimes to the past → no hit, filesScanned excludes it */ });
test("scan does not follow links and counts unreadable files as skipped", async () => {
  // fake ScanFs: a symbolic-link directory that contains a marker, and a file whose read throws
  // → no hit from the link, skipped 1, onSkip called once, result JSON excludes that path
});
test("sanitizePath hides the profile and the user name", () => {
  const env = { USERPROFILE: "C:\\Users\\example-user", USERNAME: "example-user" };
  expect(sanitizePath("c:\\users\\example-user\\AppData\\Local\\Strata\\x.log", env)).toBe("%USERPROFILE%\\AppData\\Local\\Strata\\x.log");
  expect(sanitizePath("D:\\data\\example-user\\f.txt", env)).toBe("D:\\data\\%USERNAME%\\f.txt");
});
test("cli: scan refuses a seed shorter than 16 characters", async () => {});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test bench/test/markers.test.ts bench/test/scan.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** both modules and commands. `nodeScanFs` uses `node:fs/promises` `readdir` with `withFileTypes` (its `isSymbolicLink` comes from `lstat` semantics), `stat`, and `open` plus `read` in a loop.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test bench && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Review and commit.** WORKFLOW review, full suite, `git status`, then `git add bench && git commit -m "Add marker probe and disk scanner for V-15"`.

---

### Task 17: V-15 marker search (runbook)

**Files:**
- Create: `docs/results/v-15-marker-search.md`, `docs/results/data/v-15-sent.json`, `docs/results/data/v-15-scan.json`

**Interfaces:**
- Consumes: `bench markers`, `bench scan` (Task 16); Strata as set up by Task 12; the conversation-cache finding from Task 8 Step 6.
- Produces: evidence for D-07 and section 11.3 on the engine's side.

Criterion (section 16, V-15): "The markers are found nowhere, including Strata's logs, temporary folders and crash dumps." Scope in Phase 0: Strata alone. The control service is added in Phase 1 (Closing notes; P0-12). Places Strata's documentation names: the engine log `strata-<model>.log`, `%LOCALAPPDATA%\Strata\logs`, stall dumps `strata-stall-<pid>.dmp`, `C:\Windows\LiveKernelReports\WATCHDOG`, `C:\Windows\Minidump` (`docs/TROUBLESHOOTING.md`, `docs/SAFETY.md`, `docs/DETAILS.md`), and the conversation-spill folders (`docs/DETAILS.md`).

- [ ] **Step 1: Start.** Record `$t0 = (Get-Date).ToUniversalTime().ToString("o")` in the results file. In the same PowerShell session, run `$env:BENCH_MARKER_SEED = Read-Host -MaskInput "seed"` and type a fresh random seed of at least 16 characters. The seed is then neither on screen nor in PSReadLine history. Keep the seed off the workstation's disk; write it on paper if a re-scan may be needed.

- [ ] **Step 2: Send.** Run `bun run bench markers --seed-env BENCH_MARKER_SEED --per-path 4 --out docs/results/data/v-15-sent.json`.

- [ ] **Step 3: Provoke the failure paths.**
  1. Start `bun run bench markers --per-path 4` again.
  2. During its `long` requests, kill Strata with `Stop-Process -Name strata* -Force`.
  3. Wait for the scheduled task (Task 12) to restart it.
  4. Record whether a `conversation-spill` folder or any other per-process folder was left behind, and its size.

  Task 8 Step 6 said whether the tier is active by default. If it is, note that K/V data is binary and cannot be found by a text search. Record this as a finding against section 7.1, separately from the marker result.

- [ ] **Step 4: Check the monitor stays off.** `curl.exe -s -o NUL -w "%{http_code}" -H "Authorization: Bearer $env:STRATA_API_KEY" http://127.0.0.1:8080/api-monitor` must give `404`.

- [ ] **Step 5: Scan.** In an elevated PowerShell (so system folders are readable), run `bun run bench scan --seed-env BENCH_MARKER_SEED --count <markers sent in Steps 2 and 3> --since $t0 --root C:\ --root <every other fixed drive> --out docs/results/data/v-15-scan.json`. Record `filesScanned`, `bytesScanned` and `skipped`. Copy the skipped paths from the console into the results file only as categories (for example "page file", "hibernation file", "registry hives in use"). The page file is an accepted risk (section 12.5).

- [ ] **Step 6: Clear the seed** (`Remove-Item Env:BENCH_MARKER_SEED`) and close the session.

- [ ] **Step 7: Write the results file.** Pass means zero hits. List every hit's sanitized path, if any. Under `Consequences`: any setting that must change in section 7.1, and the Phase 1 repeat with the service in the path.

- [ ] **Step 8: Review and commit.** `git add docs/results && git commit -m "Record V-15 marker search on the engine"`.

---

### Task 18: Phase 0 close-out (runbook)

**Files:**
- Create: `docs/results/phase-0-summary.md`
- Modify (by the owner, or a worker the owner explicitly instructs; WORKFLOW forbids a worker from editing a spec on its own): `ARCHITECTURE.md`, `README.md` (roadmap checkbox)

**Interfaces:**
- Consumes: every results file.
- Produces: the Phase 0 result of section 19: "A model passes, the core's unknowns are settled, and this document is updated."

- [ ] **Step 1: Write the summary.** Include:
  - a table with one row per test (V-10, V-02, V-03, V-04, V-05, V-13, V-15, V-18, plus V-14 marked "not run in Phase 0"), giving the verdict and a link to the results file;
  - every Assumption P0-nn, each marked confirmed or changed by what was observed;
  - every `Consequences` item from the results files, grouped by architecture section.

- [ ] **Step 2: The owner decides each proposed edit.** Expected edits:
  - Q-03 moves to the resolved table, with the model.
  - D-22 and D-31 statuses.
  - Section 7.1: how each setting is applied, the API key mechanism, and the conversation-cache finding.
  - Section 7.2: the `machine_busy` status, and the token-count and cancel behaviour.
  - Section 7.3: measured speeds.
  - Section 4.2: the change-of-holder delay.
  - Section 13.1: Strata's "Runs as".
  - Section 14: the runtime.
  - Section 16: test statuses, and the regrouping proposed in the Closing notes for V-13, V-14 and V-15.
  - Section 17: the decision register.

  The owner records each decision in the summary.

- [ ] **Step 3: Apply the approved edits** to `ARCHITECTURE.md`, update its "Last updated" line, and tick Phase 0 in `README.md`.

- [ ] **Step 4: Review and commit.** Reviewer checks that every edit traces to a results file and that no ID was reused or renumbered (section "How to read this document"). Then `git add docs/results ARCHITECTURE.md README.md && git commit -m "Close Phase 0: record results and update the architecture"`.

---

## Closing notes: gating tests that cannot fully run before the control service exists

Section 16 lists V-02, V-03, V-04, V-05, V-13, V-14, V-15 and V-18 as tests that gate the build. Four of them depend on code that Phase 0 does not build. Nothing is dropped; this is what the plan does and where the remainder belongs. Each proposal needs the owner's approval in Task 18.

- **V-14 (service killed mid-reply, workstation restarted mid-booking) cannot run in Phase 0.** It needs turns, bookings and timers. Bookings and timers arrive only in Phase 2 (section 19). Task 11 Step 6 gathers precursor evidence only: a hard kill of a `bun:sqlite` process, and the heartbeat-based outage measure. **Proposal:** split V-14 into an acceptance test at the end of Phase 1 (kill mid-reply; the walk-up holder keeps the turn; section 4.7) and one at the end of Phase 2 (restart mid-booking; timers restored as S-22 describes). Move it in section 16 from "tests that gate the build" to those phases.
- **V-13 tests the runtime, not the service.** Section 14 says "Test V-13 runs it for a week on Windows before the choice is final". Before the build, "it" can only be the runtime. Task 11 runs a stand-in that uses the same runtime features. **Proposal:** keep the Phase 0 run as the gate for the runtime choice, and repeat V-13 on the real control service at the end of Phase 1, before the owner relies on it daily.
- **V-15 covers the engine only.** In Phase 0 there is no gateway, service log or reverse proxy that could write prompt text to disk. **Proposal:** repeat V-15 at the end of Phase 1 with the service in the path. Repeat it again in Phase 5, once Caddy is in front, to confirm the proxy logs request lines only (section 11.3).
- **V-05 is half a client test.** Section 16 lists it as gating the build, while section 9.2 groups it with V-06, V-19 and V-20 as plugin tests. It can run now against a fake server with upstream OpenCode and a throwaway plugin (Task 14), and Phase 1's gateway needs its answer. The plugin side should be confirmed again when the real plugin is built in Phase 3.
- **V-18 is simulated at the engine.** No turns exist, so a change of holder is reproduced as alternating conversations. That is where the delay arises; the gateway adds only a turn check. A repeat in Phase 2 through real turns is optional.
- **V-10 runs through upstream OpenCode, not the fork.** Section 7.3 says "through the fork", but the fork is created in Phase 3. The plan uses the pinned upstream release (P0-01). Q-19 suggests that the fork may carry no source changes beyond branding.

## Assumptions

Each is a decision the spec leaves open. All are Proposed until the owner approves the plan.

- **P0-01** The benchmark uses the latest upstream OpenCode release at Phase 0 start, pinned with its checksum, as a stand-in for the fork.
- **P0-02** The harness and OpenCode run on the workstation against loopback Strata, under a standard local account. Task working folders are temporary and deleted after each run.
- **P0-03** The task suite (prompts, repository locations, hidden checks) stays outside this public repository. Results name tasks `T01` to `T10` only.
- **P0-04** Gate latency: first token means the first nonempty reasoning, answer or tool-call delta (Strata's protocol definition), measured cold (no cached prefix), at 30,000 ± 2% prompt tokens, in 3 runs that must all be at or under 10 s.
- **P0-05** The pass threshold is `ceil(0.6 × suite size)`, which is 6 of 10.
- **P0-06** Ranking: tasks solved, then median decode tokens per second, then the worst 30,000-token first-token time.
- **P0-07** The stability session lasts 4 hours. It passes with no request error, no health-check failure, no gap over 120 s inside a reply, and no Strata restart.
- **P0-08** The largest context that fits is the largest `--context` step (64k, 128k, 192k, 262k) at which Strata starts and answers a prompt of 90% of that size. The benchmark runs at that context.
- **P0-09** For V-04, "within a few seconds" means 5 s, for both streamed and plain requests.
- **P0-10** V-13 runs a compiled stand-in (`bun build --compile`) as a scheduled task at startup. It passes with no restart over at least 7 days and a last-day median RSS no more than 10% above the first day's median after a 1-hour warm-up. Reboots do not count as crashes.
- **P0-11** V-05 tries 409, 423, 429 and 503, and chooses by the rule in Task 14 Step 3.
- **P0-12** V-15 covers Strata only, using markers derived from a seed, and scans every fixed drive for files modified since the test started, in UTF-8 and UTF-16LE.
- **P0-13** V-18 uses two 30,000-token conversations and 6 switches. An answer is correct when it carries the conversation's own code word.
- **P0-14** Package names are `@irl/shared`, `@irl/service`, `@irl/bench` and `@irl/plugin`.
- **P0-15** CI runs on GitHub Actions on Ubuntu and Windows, with actions pinned by commit SHA and `bun audit` on every build.
- **P0-16** JSON results and their Markdown summaries are committed under `docs/results/`.
- **P0-17** The measuring proxy adds `stream_options.include_usage` to streamed requests that lack it, and records that it did so.
- **P0-18** V-02 first tries a dedicated standard local account for Strata, then the owner's account, and an administrator account only by the owner's explicit decision.

## Self-review

- **Spec coverage.**
  - V-10: Tasks 5 to 7 (tools) and Task 9 (run, gate, stability).
  - V-02: Task 12. V-03 and V-04: Tasks 4 and 13. V-05: Tasks 4 and 14. V-13: Tasks 10 and 11. V-15: Tasks 16 and 17. V-18: Tasks 5 and 15.
  - V-14: Closing notes and the Task 11 precursor.
  - The section 7.1 settings: Task 8 Step 5. Memory check against 64 GB: Task 9 Step 1. Largest context: Task 9 Step 3.
  - The architecture update: Task 18. The scaffold for Phase 1: Task 1.
- **Step scan.** Every code step names a file, the exact signatures and the spec values. Every runbook step names its command, what to observe and where the result goes. The only open choices are the documented discovery steps: the OpenCode event fixture (Task 6 Step 1), the Strata key mechanism and spill tier (Task 8 Steps 4 and 6), and the versioned installer (Task 8 Step 2). Each of these stops the task if the answer breaks an assumption.
- **Type consistency.** `ProxyRecord`, `TaskRunResult`, `LatencyResult`, `StrataClient` (with `health`) and `RunContext` are defined once and used with the same names in Tasks 6, 7, 9 and 13. The CLI exit codes (0, 1, 2) are the same in every command.
- **Review Focus.** Each of the five items has its tests in the owning task (Tasks 3, 4, 6 and 16).
- **Proportion.** Code blocks hold test names, assertions, configuration and PowerShell only. No function body is written out.
