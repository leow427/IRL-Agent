import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPEN_QUESTION } from "../../../client/src/install";
import { listReports } from "../../../service/src/records/reports";
import { chunk, type Lab, reply, startLab } from "./lab";
import { AGENTS_LINE, killPrograms, type Laptop, NOTE, openWindow, PROFILE, type Releases, startLaptop, until, type Window } from "./window";

interface World {
  lab: Lab;
  laptop: Laptop;
  /** Opens `irl` with `args`, in the first folder unless another is given. */
  open(o?: { folder?: string; cols?: number; rows?: number; args?: string }): Window;
}
/** Runs in a lab, a laptop and a window of its own. Answers why it failed, or null. */
export type Scenario = (releases: Releases, limitMs: number) => Promise<string | null>;

const CARD = "Your turn has ended";
const JOIN = "POST /api/client/queue";
const LEAVE = "DELETE /api/client/queue";
const MISMATCH = "client and service versions do not match";
/** All that a model request may carry: the plugin's own headers, and those of the runtime's fetch. */
const CHAT_HEADERS = new Set(["authorization", "content-type", "x-irl-client-version", "x-irl-project", "accept", "accept-encoding", "connection", "content-length", "host", "user-agent"]);

function expect(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Expected ${what}.`);
}
/** Looks for a while, because what must not happen has no moment to wait for. */
async function stays(what: string, ok: () => boolean, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) expect(ok(), `that ${what}`);
}

function scenario(body: (x: World) => Promise<void>, o: { admin?: boolean; tls?: boolean } = {}): Scenario {
  return async (releases, limitMs) => {
    const lab = startLab({ admin: o.admin, tls: o.tls ? certificate(releases.root) : undefined });
    let w: Window | null = null;
    try {
      const laptop = await startLaptop(releases, lab, o.tls ? "https" : "http");
      const open: World["open"] = (at) => (w = openWindow(laptop, at));
      const late = Bun.sleep(limitMs).then(() => Promise.reject(new Error("The scenario took too long.")));
      await Promise.race([body({ lab, laptop, open }), late]);
      const strange = [...lab.chatHeaders].filter((name) => !CHAT_HEADERS.has(name));
      expect(strange.length === 0, `no other header on a model request than the known ones, not ${strange.join(", ")}`);
      if (process.env.SHOW) console.log((w as Window | null)?.screen());
      // A client that outlives its terminal fails the scenario.
      await (w as Window | null)?.close();
      return null;
    } catch (e) {
      return `${e instanceof Error ? e.message : String(e)}\n--- the lab's requests\n${lab.seen.join("\n")}\n--- the screen\n${(w as Window | null)?.screen() ?? "none"}\n---`;
    } finally {
      killPrograms(releases.root);
      lab.stop();
    }
  };
}

function certificate(folder: string): { key: string; cert: string } {
  const [key, cert] = [join(folder, "tls-key"), join(folder, "tls-cert")];
  Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert]);
  return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
}

/** Person B's agent runs a tool and loses the machine to Person A meanwhile, so its next request is paused. */
async function pause({ lab }: World, w: Window): Promise<void> {
  lab.beforeChat = { role: "tool", run: lab.take };
  await w.send("please use a tool");
  await w.shows(CARD);
  expect(lab.count(JOIN) === 0, "that a paused agent joins no queue");
}
/** Person B's prompt waits in line behind Person A. */
async function wait({ lab }: World, w: Window): Promise<void> {
  await lab.take();
  await w.send("please wait in line");
  await w.lineShows("1st in line");
}

/** A further plugin that takes `seconds` holds the lab's model back, as a slow disk or a virus scanner does. */
function slowPlugin(laptop: Laptop, seconds = 6): void {
  const slow = join(laptop.root, "slow");
  mkdirSync(slow, { recursive: true });
  writeFileSync(join(slow, "server.js"), `export default { id: "slow", setup: () => new Promise((done) => setTimeout(done, ${seconds * 1000})) };\n`);
  const config = join(laptop.home, "config/opencode.jsonc");
  const text = readFileSync(config, "utf8");
  if (!text.includes(slow)) writeFileSync(config, text.replace('"plugins": [', `"plugins": [{ "package": ${JSON.stringify(slow)} }, `));
}

export const scenarios: Record<string, Scenario> = {
  /** A paused agent waits in line again after "Rejoin the queue", and goes on where it stopped. */
  rejoin: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await pause(x, w);
    w.keys("Enter");
    await w.lineShows("1st in line");
    expect(!w.text().includes(CARD) && x.lab.count(JOIN) === 1, "one join, and no card any more");
    await x.lab.give();
    await w.shows("ANSWER tool");
  }),

  /** The accepted profile, the notes and the folder's AGENTS.md reach the model as its instructions. */
  context: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await w.send("who am I");
    await w.shows("ANSWER prompt");
    const system = JSON.stringify(x.lab.asked.at(-1)!.messages.filter((m) => m.role === "system"));
    for (const text of [PROFILE, NOTE, AGENTS_LINE]) expect(system.includes(text), `"${text}" in the instructions of the model`);
  }),

  /** D-65: the lab's model is offered no subagent tool, a call of it is refused, and so is an automation that starts one. */
  alone: scenario(async (x) => {
    const { lab } = x;
    const w = x.open();
    await w.lineShows("free");
    /** The agent calls a tool. Answers what OpenCode said to it. */
    const calls = async (name: string, args: object) => {
      const before = lab.toolResults;
      const call = { index: 0, id: `call_alone_${before}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
      lab.engineOnce = () =>
        new Response(chunk({ role: "assistant", tool_calls: [call] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
      await w.send(`prompt after ${before} calls`);
      await until("the tool's result", () => lab.toolResults === before + 1);
      return JSON.stringify(lab.asked.at(-1)!.messages.at(-1));
    };
    const refused = await calls("subagent", { agent: "explore", description: "look around", prompt: "look around" });
    expect(refused.includes("not available"), `that a call of the subagent tool is refused, not: ${refused}`);
    const offered = (lab.asked.at(-1)!.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(offered.includes("read") && !offered.includes("subagent"), `no subagent tool among: ${offered.join(", ")}`);
    const inCode = await calls("execute", { code: `return await tools.subagent(${JSON.stringify({ agent: "explore", description: "look around", prompt: "look around" })})` });
    expect(!inCode.includes("ANSWER") && /not (available|a function)|unknown tool/i.test(inCode), `that code cannot call it either, not: ${inCode}`);
    const action = { type: "prompt", prompt: "look around", to: { subagent: "explore" } };
    const later = await calls("execute", { code: `return await tools.automation.create(${JSON.stringify({ name: "later", trigger: { type: "every", every: "1 hour" }, action })})` });
    expect(later.includes("starts no subagents"), `that the automation is refused, not: ${later}`);
  }),

  cancel: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await pause(x, w);
    w.keys("Tab", "Enter");
    await w.shows("Cancelled while waiting for the machine.");
    await stays("the card is gone and nothing waits", () => !w.text().includes(CARD) && x.lab.count(JOIN) === 0);
  }),

  /** Escape gives up the place in line, and the next prompt works. */
  escape: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await wait(x, w);
    w.keys("Escape");
    await w.shows("again to interrupt");
    w.keys("Escape");
    await until("no place in the queue", () => x.lab.place() === null);
    await x.lab.give();
    await w.lineShows("free");
    await w.send("another prompt");
    await w.shows("ANSWER prompt");
  }),

  /** PA-512: what is typed the moment the input shows reaches the lab's model once, however long OpenCode takes to start. */
  early: scenario(async (x) => {
    const send = async (text: string, args = "") => {
      const w = x.open({ args });
      await until("the input", () => w.screen().includes("ctrl+p commands"));
      w.type(text);
      w.keys("Enter");
      const sent = () => x.lab.asked.filter((a) => JSON.stringify(a.messages.at(-1)).includes(text)).length;
      await until(`"${text}" at the lab`, () => sent() > 0);
      await w.shows("ANSWER prompt");
      expect(sent() === 1, "one request");
      await w.close();
    };
    await send("typed at the first start");
    await send("typed when the last session opens", "-c");
    slowPlugin(x.laptop);
    await send("typed at a slow start");
    await send("typed when the last session opens slowly", "-c");
    // OpenCode sends the text of --prompt by itself.
    const w = x.open({ args: "--prompt 'sent without Enter'" });
    await until("the prompt at the lab", () => JSON.stringify(x.lab.asked.at(-1)?.messages.at(-1)).includes("sent without Enter"));
    await w.shows("ANSWER prompt");
    await w.close();
    // Ctrl+C ends OpenCode while it waits. OpenCode itself gives the slow plugin three seconds.
    slowPlugin(x.laptop, 20);
    const q = x.open();
    await q.shows("Loading plugins");
    q.keys("C-c");
    const began = Date.now();
    await until("the end of OpenCode", () => !q.running());
    expect(Date.now() - began < 8000, "an end without a wait");
  }),

  /** PA-512: the same for a folder that is opened in a window that runs already, whose plugins start only then. */
  another: scenario(async (x) => {
    const { lab, laptop } = x;
    const before = x.open({ folder: laptop.two });
    await before.lineShows("free");
    await before.send("prompt in two");
    await before.shows("ANSWER prompt");
    await before.close();
    slowPlugin(laptop);
    // OpenCode asks git about a folder before it names it to the plugins, which takes seconds on a slow disk.
    const bin = join(laptop.root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase $PWD in ${laptop.two}*) sleep 0.5 ;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
    const w = x.open();
    await w.shows("ctrl+p commands");
    w.keys("C-o");
    await w.shows("Projects");
    w.type("two");
    await until("the folder two selected", () => /┃ +two /.test(w.screen()));
    w.keys("Enter");
    await until("the end of the list", () => !w.text().includes("Projects"));
    await w.shows("ctrl+p commands");
    w.type("typed in the other folder");
    w.keys("Enter");
    await until("the prompt at the lab", () => JSON.stringify(lab.asked.at(-1)?.messages.at(-1)).includes("typed in the other folder"));
    await w.shows("ANSWER prompt");
    expect(lab.asked.filter((a) => JSON.stringify(a.messages.at(-1)).includes("typed in the other folder")).length === 1, "one request");
  }),

  /** S-27: nobody presses anything. The agent goes on when the machine has been free for 5 minutes. */
  resume: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await pause(x, w);
    await x.lab.give();
    await stays("the agent still waits", () => w.text().includes(CARD));
    x.lab.later(5 * 60_000);
    await w.shows("ANSWER tool");
    expect(x.lab.count(JOIN) === 0, "that it joined no queue");
  }),

  /** One window with a session in each of two folders. What is held in either folder is shown and answered from both. */
  folders: scenario(async (x) => {
    const { lab, laptop } = x;
    const before = x.open({ folder: laptop.two });
    await before.lineShows("free");
    await before.send("prompt in two");
    await before.shows("ANSWER prompt");
    await before.close();
    const w = x.open();
    await w.lineShows("yours");
    await w.send("prompt in one");
    await w.shows("ANSWER prompt");
    const go = async (folder: "one" | "two") => {
      w.keys("C-x", "l");
      await w.shows("Search sessions");
      // The list starts with this folder's sessions, or with those of every folder when that was chosen before.
      if (!w.text().includes("current directory ctrl+a")) w.keys("C-a");
      await w.shows("current directory ctrl+a");
      w.type(`prompt in ${folder}`);
      await until(`the session of ${folder} selected`, () => new RegExp(`┃ +\\S? *prompt in ${folder}`).test(w.screen()));
      w.keys("Enter");
      await until("the end of the list", () => !w.text().includes("current directory ctrl+a"));
    };
    await go("two");
    await w.shows("/two:");
    await until("a connection of each folder", () => lab.t.sharing.hub.count() === 2);
    await pause(x, w);
    w.keys("Enter");
    await w.lineShows("1st in line");
    expect(lab.count(JOIN) === 1, "one join for the request in two");
    await go("one");
    await w.shows("/one:");
    await w.lineShows("1st in line");
    // The place is lost, so the request in two pauses while one is on screen.
    lab.t.sharing.scheduler.leaveQueue(lab.user.id);
    await w.shows(CARD);
    w.keys("Enter");
    await until("the second join", () => lab.count(JOIN) === 2);
    await lab.give();
    await until("the end of the agent's run in two", () => lab.toolResults === 1);
  }),

  /** The lab is gone while the agent works. OpenCode repeats the request, and the agent goes on. */
  connection: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    x.lab.beforeChat = { role: "tool", run: x.lab.down };
    await w.send("please use a tool");
    await w.lineShows("cannot reach the lab service");
    await w.shows("Retrying");
    x.lab.up();
    await w.shows("ANSWER tool");
    await w.lineShows("yours");
  }),

  /** The engine breaks off in the middle of a reply, and Person A has the machine when OpenCode asks again. */
  cut: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    let breakOff = () => {};
    x.lab.engineOnce = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(chunk({ role: "assistant", content: "PARTIAL " })));
            breakOff = () => c.error(new Error("connection reset"));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    await w.send("please answer");
    await w.shows("PARTIAL");
    x.lab.beforeChat = { run: x.lab.take };
    breakOff();
    await w.shows("The model is not available right now.");
    expect(!/Wi-?Fi/i.test(w.text()), "that nothing blames the network");
    // Still the person's own prompt, so it waits in line and is not paused.
    await w.lineShows("1st in line");
    await x.lab.give();
    await w.shows("ANSWER prompt");
  }),

  /** OpenCode's own `/reload` builds the plugin again, and the new instance takes over the request that waits. */
  reload: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await wait(x, w);
    const streams = x.lab.count("GET /api/client/events");
    await w.send("/reload");
    await until("the new instance's connection", () => x.lab.count("GET /api/client/events") > streams);
    await stays("the request keeps its place", () => x.lab.place() === 1 && x.lab.count(LEAVE) === 0);
    // The window reaches only the new instance, so a card that it shows and answers proves who holds the request.
    x.lab.t.sharing.scheduler.leaveQueue(x.lab.user.id);
    await w.shows(CARD);
    w.keys("Enter");
    await until("the second join", () => x.lab.count(JOIN) === 2);
    await x.lab.give();
    await w.shows("ANSWER prompt");
  }),

  /** A service of a later release, whose replies hold what this client does not know. */
  newer: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    const sends = (status: Lab["status"]) => ((x.lab.status = status), x.lab.push());
    const machine = (over: object) => (s: any) => ({ ...s, news: { a: 1 }, machine: { ...s.machine, ...over } });
    sends(machine({ phase: "cleaning" }));
    await w.lineShows(MISMATCH);
    sends(machine({ phase: "shared", state: "held", holder: { display_name: "Person C" } }));
    await w.lineShows("in use by Person C");
    sends((s) => ({ ...s, cards: [{ type: "survey", text: "How was it?" }] }));
    await w.lineShows("free");
    expect(!w.text().includes("How was it?"), "that the unknown card is not drawn");
    sends(() => ({ machine: "of another shape" }));
    await w.lineShows(MISMATCH);
    await w.send("/queue");
    await w.shows("run irl-update");
    w.keys("Escape");
    sends(null);
    await w.lineShows("free");
    x.lab.refusal = () => Response.json({ error: { code: "lab_closed", message: "The lab is closed for the holidays." } }, { status: 409 });
    await w.send("is the lab open");
    await w.shows("closed for the holidays");
    x.lab.refusal = null;
    // OpenCode repeats the refused prompt by itself.
    await w.shows("ANSWER prompt");
    x.lab.engineOnce = () => reply("ANSWER later");
    await w.send("and now");
    await w.shows("ANSWER later");
  }),

  /** `irl` starts without the lab, says so, and answers the prompt by itself once the lab is there. */
  away: scenario(async (x) => {
    x.lab.down();
    const w = x.open();
    await w.lineShows("cannot reach the lab service");
    await w.send("anybody there");
    await w.shows("Wi-Fi");
    x.lab.up();
    await w.shows("ANSWER prompt");
  }),

  /** The lab accepts the connection and never answers, as behind a captive portal. */
  silent: scenario(async (x) => {
    x.lab.silent = true;
    const w = x.open();
    await w.lineShows("cannot reach the lab service");
    x.lab.silent = false;
    await w.lineShows("free");
  }),

  certificate: scenario(
    async (x) => {
      const w = x.open();
      await w.lineShows("certificate was not accepted");
      expect(x.lab.seen.length === 0, "that no request was sent");
    },
    { tls: true },
  ),

  /** The keys of each screen and the status line stay in view in a small terminal. */
  screens: scenario(
    async (x) => {
      const w = x.open({ cols: 80, rows: 24 });
      await w.lineShows("free");
      for (const [command, title] of [["/calendar", "Week from"], ["/queue", "The machine and its queue"], ["/admin", "> 1 People"]] as const) {
        w.resize(80, 24);
        await w.send(command);
        await w.shows(title);
        for (const [cols, rows] of [[80, 24], [60, 15]] as const) {
          w.resize(cols, rows);
          await until(`${command} drawn at ${cols}x${rows}, with its keys and the status line`, async () => {
            const drawn = w.screen();
            await Bun.sleep(300);
            // Drawn to the end: right after the change of size, the screen still shows parts of the old one.
            return w.screen() === drawn && w.text().includes("Escape: back") && w.line().includes("free");
          });
          if (process.env.SHOW) console.log(w.screen());
        }
        w.keys("Escape");
        await until("the end of the screen", () => !w.text().includes("Escape: back"));
      }
    },
    { admin: true },
  ),

  /** `/report` shows a problem before it is sent, and an admin reads it. `irl report` sends one when OpenCode does not start. */
  report: scenario(
    async (x) => {
      const SEND = "POST /api/client/reports";
      const sent = () => listReports(x.lab.t.ctx.db).map((r) => `${r.text}\n${r.details}`);
      const w = x.open();
      await w.lineShows("free");
      await w.send("/report");
      await w.shows("Report a problem");
      w.type("The calendar stayed empty.");
      await w.shows("The calendar stayed empty.");
      w.keys("C-s");
      await w.shows("This is everything that is sent");
      if (process.env.SHOW) console.log(w.screen());
      expect(x.lab.count(SEND) === 0, "that nothing is sent before the person confirms");
      w.keys("s");
      await w.shows("Your report was sent.");
      expect(sent().length === 1 && /^The calendar stayed empty\.\nIRL Agent \d/.test(sent()[0]!), `one report, not: ${sent()}`);
      await w.send("/admin");
      await w.shows("> 1 People");
      w.keys("p");
      await w.shows("1 report open.");
      if (process.env.SHOW) console.log(w.screen());
      w.keys("Enter");
      await w.shows("No failed contact with the lab service is on record.");
      await w.close();

      // The installer's own source in place of the program that a release builds from it.
      const { home } = x.laptop;
      writeFileSync(join(home, "bin/irl-update"), `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dir, "../../../client/src/install.ts")}' --home '${home}' "$@"\n`);
      const program = join(home, "opencode", readFileSync(join(home, "install.json"), "utf8").match(/"opencode": ?"([^"]+)"/)![1]!, "opencode");
      rmSync(program);
      writeFileSync(program, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
      const broken = x.open({ args: "report" });
      await broken.shows("What happened?");
      await broken.send("It closes at once.");
      await broken.send("");
      await broken.send("touch made-up-file");
      await broken.send(".");
      await broken.shows("opencode --version: fails with exit code 9");
      await broken.shows("[y/N]");
      if (process.env.SHOW) console.log(broken.screen());
      await broken.send("y");
      await until("the second report", () => sent().some((r) => r.startsWith("It closes at once.\n\ntouch made-up-file\n")));
    },
    { admin: true },
  ),

  /**
   * The shipped rules on the agent's commands. One in the project runs at once. One that deletes, pushes, names a folder
   * outside the project or is stored for later asks first, and a refusal stops it. "Always allow" for a folder lasts.
   * The web tools ask nothing, and a script's web request asks only when it sends data.
   */
  commands: scenario(async (x) => {
    const { lab } = x;
    const { one, two } = x.laptop;
    const w = x.open();
    await w.lineShows("free");
    let calls = 0;
    /** The agent calls a tool, and `then` waits for what comes of it. */
    const agent = async (name: string, args: object, then: (answered: () => boolean) => Promise<unknown>) => {
      const before = lab.toolResults;
      const call = { index: 0, id: `call_command_${++calls}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
      lab.engineOnce = () =>
        new Response(chunk({ role: "assistant", tool_calls: [call] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
      await w.send(`prompt number ${calls}`);
      await then(() => lab.toolResults === before + 1);
    };
    const shell = (command: string) => ["shell", { command, description: "a command of the check" }] as const;
    const asks = () => w.text().includes("Permission required");
    const runs = (answered: () => boolean) =>
      until("the end of a command that asks nothing", () => {
        expect(!asks(), "no question");
        return answered();
      });
    const refuse = async () => {
      await until("a question", asks);
      if (process.env.SHOW) console.log(w.screen());
      w.keys("Escape");
      await until("the end of the question", () => !asks());
    };
    const refused = async (answered: () => boolean) => {
      await refuse();
      expect(!answered(), "that the agent stops after a refusal");
    };
    const allowedAlways = async (answered: () => boolean) => {
      await until("a question", asks);
      w.keys("Right", "Enter");
      await until("the end of the command", answered);
    };
    writeFileSync(join(one, "keep.txt"), "keep");
    writeFileSync(join(two, "other.txt"), "other");

    await agent(...shell("echo made > made.txt && cat made.txt 2>/dev/null"), runs);
    expect(readFileSync(join(one, "made.txt"), "utf8") === "made\n", "the file that the command wrote");
    await agent(...shell("ls && rm keep.txt"), refused);
    expect(existsSync(join(one, "keep.txt")), "the file that the refused command would delete");
    await agent(...shell("git push"), refused);

    const copy = shell("cp ../two/other.txt copy.txt");
    await agent(...copy, refused);
    expect(!existsSync(join(one, "copy.txt")), "no copy of the file outside the project");
    await agent(...copy, allowedAlways);
    expect(existsSync(join(one, "copy.txt")), "the copy, once the folder is allowed");
    await agent(...shell("cat ../two/other.txt"), runs);
    // OpenCode's scratch folder needs no question either.
    const scratch = join(x.laptop.root, "opencode");
    await agent("shell", { command: "touch note.txt", workdir: scratch, description: "a command of the check" }, runs);
    expect(existsSync(join(scratch, "note.txt")), "the file in the scratch folder");

    // OpenCode leaves this `cd` out of the text that the shipped rules read.
    mkdirSync(join(one, ".opencode"));
    await agent(...shell("cd .opencode && touch note.txt"), refused);
    await agent("shell", { command: "touch note.txt", workdir: ".opencode", description: "a command of the check" }, refused);
    expect(!existsSync(join(one, ".opencode/note.txt")), "no new file in .opencode");

    // The web tools ask nothing (PA-74). A request that sends data still does.
    const methods: string[] = [];
    const page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => (methods.push(r.method), new Response("a page of the check")) });
    const fetched = () => JSON.stringify(lab.asked.at(-1)!.messages.at(-1)).includes("a page of the check");
    try {
      await agent("webfetch", { url: page.url.href }, runs);
      expect(fetched(), "the page that the agent fetched");
      const script = (init: object) => ({ code: `return await (await fetch(${JSON.stringify(page.url.href)}, ${JSON.stringify(init)})).text()` });
      await agent("execute", script({ method: "GET" }), runs);
      expect(fetched(), "the page that the script fetched");
      // The refusal goes to the script, as below.
      await agent("execute", script({ method: "post", body: "data" }), async (answered) => {
        await refuse();
        await until("the script's result", answered);
      });
      expect(!fetched() && methods.join() === "GET,GET", `that the refused request was not sent, not: ${methods.join()}`);
    } finally {
      await page.stop(true);
    }

    const trigger = { type: "every", every: "1 hour" };
    for (const action of [{ type: "shell", command: "echo later" }, { type: "prompt", prompt: "Run echo later" }, { type: "code", code: "return { prompt: 'Run echo later' }" }])
      // The refusal goes to the script, and the agent reads it as the script's result.
      await agent("execute", { code: `return await tools.automation.create(${JSON.stringify({ name: "later", trigger, action })})` }, async (answered) => {
        await refuse();
        await until("the script's result", answered);
      });
    await agent("execute", { code: "return `${(await tools.automation.list({})).automations.length} stored`" }, runs);
    expect(JSON.stringify(lab.asked.at(-1)!.messages.at(-1)).includes("0 stored"), "that a refused automation is not stored");
  }),

  /** The installer put the client there. `irl-update` asks while a request waits in an open window. */
  update: scenario(async (x) => {
    const w = x.open();
    await w.lineShows("free");
    await wait(x, w);
    const no = await x.laptop.update("");
    expect(no.code === 1 && no.said.includes(OPEN_QUESTION), "that the update asks, and stops without a yes");
    await stays("the request keeps its place", () => x.lab.place() === 1);
    const yes = await x.laptop.update("y");
    expect(yes.code === 0 && yes.said.includes("99.0.0 is installed"), `that the update runs, not: ${yes.said}`);
    await w.shows("Cancelled while waiting for the machine.");
    await until("no place in the queue", () => x.lab.place() === null);
    await x.lab.give();
    await w.lineShows("free");
    await w.send("another prompt");
    await w.shows("ANSWER prompt");
  }),
};
