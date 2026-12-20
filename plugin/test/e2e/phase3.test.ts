import { afterEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS, type StatusResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../../service/test/support/wait";
import { filesIn, type Laptop, startLab, stateOf } from "../support/lab";

const SEC = 1000;
const MIN = 60 * SEC;
const STUDENT_A = "0000000";
const STUDENT_B = "0000001";
const PROFILE = "Person A writes firmware for the greenhouse robot.";
const EDITED = "Person A now writes the web page.";
const NOTE = "Prefers short commits.";
/** Far above the time the test takes, for a slow Windows runner. */
const TIMEOUT_MS = 60_000;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** Section 19, Phase 3: two people take turns from their own clients, over real HTTP with fake clocks and a fake engine. */
test("Phase 3 end to end: sign-in, turns, hold, pause, Rejoin, profile, project, memory, no secrets", async () => {
  const { engine, base, code, laptop, pass, logs: logged } = await startLab(cleanups, { studentId: STUDENT_A });
  const admin = async (method: string, path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${a.key()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(res.ok).toBe(true);
    return (await res.json()) as any;
  };

  const a = await laptop("a");
  const b = await laptop("b");
  const laptops = [a, b];

  // 1. Both sign in through the RPC operation. A's is the account's first device.
  expect(await a.call("sign_in", { student_id: STUDENT_A, code })).toEqual({ display_name: "Person A", first_device: true });
  await admin("POST", "/api/admin/users", { display_name: "Person B", student_id: STUDENT_B, role: "staff" });
  expect(await b.call("sign_in", { student_id: STUDENT_B })).toMatchObject({ display_name: "Person B" });
  for (const l of laptops) await stateOf(l, (s) => s.service === "ok" && s.status !== null);
  const idA = (await a.state()).account!.userId;

  // A's own profile, accepted because A saved it here, and the project of A's folder.
  await a.call("save_profile", { body: PROFILE });
  const { project } = await a.call("admin_create_project", { user_id: idA, name: "Greenhouse" });
  await a.call("set_project", { directory: a.directory, project_id: project.id });

  // 2. A's instruction is answered, and A holds the machine.
  const first = await a.request("ses_a1", "A's first instruction");
  expect(first.status).toBe(200);
  expect(first.text).toContain("hello from the fake");
  await stateOf(a, (s) => s.status!.machine.held_by_you);

  // 3. B's instruction is refused, and B waits in the queue.
  let answerB: Awaited<ReturnType<Laptop["request"]>> | undefined;
  const heldB = b.request("ses_b1", "B's instruction").then((r) => (answerB = r));
  const waiting = await stateOf(b, (s) => s.hold !== null && s.status!.queue.your_position !== null);
  expect(waiting.hold).toEqual({ mode: "waiting", count: 1 });
  expect(waiting.status!.queue.your_position).toBe(1);
  expect(b.chats().map((c) => c.status)).toEqual([MACHINE_BUSY_STATUS]);

  // 4. A keeps working, so A's turn ends at the 15-minute limit (S-08) and not by the quiet lapse (S-11).
  await pass(8 * MIN);
  expect((await a.request("ses_a1", "A's second instruction")).status).toBe(200);
  await pass(7 * MIN - 5 * SEC);
  expect(answerB).toBeUndefined();
  await pass(5 * SEC);
  await heldB;
  expect(answerB).toMatchObject({ status: 200, text: expect.stringContaining("hello from the fake") });
  expect((await stateOf(b, (s) => s.status!.machine.held_by_you)).hold).toBeNull();
  // The same request was sent twice and reached the engine once.
  expect(b.chats().map((c) => c.status)).toEqual([MACHINE_BUSY_STATUS, 200]);

  // 5. A's agent goes on without A. Its request is refused and pauses, and A does not join the queue.
  const heldA = a.request("ses_a1", "A's automatic request", "automatic");
  expect((await stateOf(a, (s) => s.hold !== null)).hold).toEqual({ mode: "paused", count: 1 });
  await pass(10 * SEC);
  const queue = async () => ((await (await fetch(`${base}/api/client/status`, { headers: { authorization: `Bearer ${a.key()}` } })).json()) as StatusResponse).queue;
  expect(await queue()).toEqual({ entries: [], your_position: null });
  expect((await a.state()).hold).toEqual({ mode: "paused", count: 1 });

  // 6. Rejoin puts A in the queue.
  await a.call("rejoin");
  expect((await queue()).your_position).toBe(1);
  expect((await a.state()).hold).toEqual({ mode: "waiting", count: 1 });

  // 7. A's requests carried A's profile and project, B's carried nothing of A's, and none carried OpenCode's headers.
  const bodies = engine.received.map((r) => JSON.stringify(r.body));
  const bodiesA = bodies.filter((t) => t.includes("A's "));
  const bodiesB = bodies.filter((t) => t.includes("B's "));
  expect([bodiesA.length, bodiesB.length]).toEqual([2, 1]);
  for (const t of bodiesA) expect(t).toContain(PROFILE);
  expect(bodiesB[0]).not.toContain("Person A");
  expect(a.chats().length).toBe(3);
  for (const c of a.chats()) expect(c.headers).toMatchObject({ authorization: `Bearer ${a.key()}`, "x-irl-project": String(project.id) });
  for (const c of b.chats()) {
    expect(c.headers.authorization).toBe(`Bearer ${b.key()}`);
    expect(c.headers).not.toHaveProperty("x-irl-project");
  }
  for (const c of [...a.chats(), ...b.chats()]) expect(Object.keys(c.headers).filter((h) => h.startsWith("x-opencode-"))).toEqual([]);

  // B ends the turn, so A's paused request is sent and A holds the machine again.
  await b.call("release");
  await pass(MIN);
  expect((await heldA).status).toBe(200);

  // 8. An admin edits A's profile. A new session reads it, asks A, and still sends the accepted copy.
  await admin("PUT", `/api/admin/users/${idA}/profile`, { body: EDITED });
  expect((await a.request("ses_a2", "A's third instruction")).status).toBe(200);
  const third = JSON.stringify(engine.received.at(-1)!.body);
  expect(third).toContain("A's third instruction");
  expect(third).toContain(PROFILE);
  expect(third).not.toContain(EDITED);
  await until(() => a.host.rpcEvents().some((e) => e.name === "ask" && (e.data as { kind: string }).kind === "profile"));
  expect(await a.call("profile")).toMatchObject({ accepted: { body: PROFILE }, current: { body: EDITED, updated_by: "admin" } });

  // 9. A note the agent saves is in A's file and in the next session's request, as a session reads its notes once.
  const remember = a.host.tools().find((t) => t.name === "remember") as Plugin.ToolInfo;
  const saved = await remember.execute(
    { action: "save", section: "coding", note: NOTE },
    { sessionID: "ses_a2", agent: "build", messageID: "msg_2", id: "call_1", signal: new AbortController().signal, progress: async () => {} },
  );
  expect(saved.content).toBe(`Saved: ${NOTE}`);
  expect(readFileSync(join(a.dataDir, "memory", `account-${idA}.md`), "utf8")).toContain(`- ${NOTE}`);
  expect((await a.request("ses_a3", "A's fourth instruction")).status).toBe(200);
  expect(JSON.stringify(engine.received.at(-1)!.body)).toContain(NOTE);

  // Neither stream dropped, so every wake above came over the first stream.
  for (const l of laptops) expect(l.sent.filter((s) => s.path === "/api/client/events").length).toBe(1);

  // 10. No log line and nothing the client stores or shows holds a student ID, and the key is only under `device`.
  const logs = logged();
  expect(logs).toContain("service.started");
  expect(logs).not.toContain('"level":"error"');
  const keys = laptops.map((l) => l.key());
  for (const key of keys) expect(key.length).toBeGreaterThan(20);
  for (const secret of [STUDENT_A, STUDENT_B, ...keys]) expect(logs).not.toContain(secret);
  for (const l of laptops) {
    const files = filesIn(l.dataDir);
    expect(files.map((f) => f.name)).toContain("state.json");
    for (const f of files) {
      for (const id of [STUDENT_A, STUDENT_B]) expect(f.text).not.toContain(id);
      const rest = f.name === "state.json" ? JSON.stringify({ ...JSON.parse(f.text), device: undefined }) : f.text;
      for (const key of keys) expect(rest).not.toContain(key);
    }
    const shown = JSON.stringify(l.host.rpcEvents());
    for (const secret of [STUDENT_A, STUDENT_B, ...keys]) expect(shown).not.toContain(secret);
  }
}, TIMEOUT_MS);
