/// <reference path="../../../client/src/text.d.ts" />
import { createHash } from "node:crypto";
import { constants, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type InstallerDeps, install, run, update } from "../../../client/src/install";
import { type Pin, PLAIN_FILES, host, pluginFiles } from "../../../client/src/setup";
import { platformName } from "../../../client/src/home";
import { formatManifest, spawnRun } from "@irl/shared";
import { profileDigest, putProfile } from "../../../service/src/identity/profiles";
import { emptyNotes, serializeNotes } from "../../src/core/memory/notes";
import type { Lab } from "./lab";

const REPO = join(import.meta.dir, "../../..");
const PLATFORM = platformName(process.platform, process.arch);
const INSTALLER = `client/${PLATFORM}/irl-install`;
/** Generous, for a loaded computer: a check that passes never waits this long. */
const PATIENCE_MS = 45_000;
/** What the person's laptop holds for the model: the accepted profile, a note, and a line of the folder's AGENTS.md. */
export const PROFILE = "I work on the robot arm.";
export const NOTE = "Prefers short functions.";
export const AGENTS_LINE = "Write every length in millimeters.";
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/**
 * What OpenCode and tmux get of this computer: neither the person's home nor any of their variables. Every request to
 * another computer goes to a proxy that does not exist, so no check reaches a model outside.
 */
export const cleanEnv = (root: string) => ({ HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1", HOME: join(root, "home"), TMPDIR: root, PATH: `${join(root, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/sh", TERM: "xterm-256color", LANG: "en_US.UTF-8" });

export async function until<T>(what: string, look: () => T | Promise<T>, ms = PATIENCE_MS): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await Bun.sleep(50)) {
    const seen = await look();
    if (seen) return seen;
    if (Date.now() > end) throw new Error(`Not seen: ${what}`);
  }
}

/** The programs whose command line names a path below `folder`, as only those of this check do. */
export function programsIn(folder: string): number[] {
  const ps = Bun.spawnSync(["ps", "-Aww", "-o", "pid=,args="]).stdout.toString();
  return ps.split("\n").filter((l) => l.includes(`${folder}/`)).map((l) => parseInt(l, 10)).filter((pid) => pid !== process.pid);
}

export function killPrograms(folder: string): void {
  for (const pid of programsIn(folder)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

/** The files of this repository as releases signed with a key of this run, and a copy of the OpenCode program. */
export async function prepareReleases(root: string, opencode: string, pin: Pin) {
  // A copy, because the installer sets the mode of its program. Where the file system can, it takes no space.
  const program = join(root, "program");
  copyFileSync(opencode, program, constants.COPYFILE_FICLONE);
  const key = join(root, "key");
  await spawnRun("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", key]);
  const signers = `irl-release ${readFileSync(`${key}.pub`, "utf8").trim()}\n`;
  const files = await pluginFiles({ pluginDir: join(REPO, "plugin"), run: host.run });
  for (const path of PLAIN_FILES) files.set(path, readFileSync(join(REPO, path)));
  files.set("trust/allowed_signers", Buffer.from(signers));

  const release = async (version: string) => {
    const installer = join(root, `installer-${version}`);
    // It becomes irl-update, which the launcher starts. The checks below update by hand.
    writeFileSync(installer, `#!/bin/sh\n# installer ${version}\n`);
    const all = new Map(files).set(INSTALLER, readFileSync(installer));
    const manifest = join(root, `release-${version}.txt`);
    writeFileSync(manifest, formatManifest({ version, commit: "0".repeat(40), opencode: pin.opencode.version, schema: 1, files: [...all].map(([path, data]) => ({ path, sha256: sha256(data) })) }));
    await spawnRun("ssh-keygen", ["-Y", "sign", "-f", key, "-n", "irl-release", manifest]);
    const served = new Map([...all].map(([path, data]) => [`releases/${version}/${path}`, data]));
    served.set("release.txt", readFileSync(manifest)).set(`releases/${version}/release.txt.sig`, readFileSync(`${manifest}.sig`));
    return { version, installer, manifest, served };
  };
  // The archive is never downloaded or unpacked: this computer's program takes its place.
  const archive = "no archive";
  const { file } = pin.opencode.assets[PLATFORM]!;
  return { root, program, archive, signers, pin: (version: string): Pin => ({ irl_version: version, opencode: { version: pin.opencode.version, assets: { [PLATFORM]: { file, sha256: sha256(archive) } } } }), first: await release(pin.irl_version), next: await release("99.0.0") };
}
export type Releases = Awaited<ReturnType<typeof prepareReleases>>;

/** A laptop: the client as its own installer puts it there, signed in to the lab, with two folders to work in. */
export async function startLaptop(r: Releases, lab: Lab, scheme = "http") {
  const folder = mkdtempSync(join(r.root, "laptop-"));
  const home = join(folder, "irl");
  const service = `${scheme}://127.0.0.1:${lab.port}`;
  const [one, two] = [join(folder, "one"), join(folder, "two")];
  for (const dir of [one, two]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README.md"), "A folder of the check.\n");
    writeFileSync(join(dir, "AGENTS.md"), `${AGENTS_LINE}\n`);
    Bun.spawnSync(["git", "init", "-q", dir], { env: cleanEnv(r.root) });
  }

  const deps = (release: Releases["first"], o: { program?: string; answer?: string; said?: string[] } = {}): InstallerDeps => ({
    home,
    pin: r.pin(release.version),
    signers: r.signers,
    program: o.program ?? release.installer,
    check: spawnRun,
    which: () => "/installed",
    env: {},
    print: (line) => void o.said?.push(line),
    prompt: async (question) => (o.said?.push(question), o.answer ?? ""),
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      const body = req.url.startsWith(`${service}/install/`) ? release.served.get(path.slice("/install/".length)) : r.archive;
      return new Response(body as string | undefined, { status: body === undefined ? 404 : 200 });
    },
    run: async (cmd) => {
      // The downloaded installer, and otherwise the command that unpacks OpenCode's archive into its last argument.
      if (cmd[1] === "--service") return run(deps(release, { ...o, program: cmd[0] }), cmd.slice(1));
      linkSync(r.program, join(cmd.at(-1)!, "opencode"));
      return 0;
    },
  });
  await install(deps(r.first), { service, manifest: r.first.manifest, signature: `${r.first.manifest}.sig` });

  // Signed in, with the notice and the profile accepted and both folders without a project, so that no question opens
  // over the check.
  const userId = lab.user.id;
  putProfile(lab.t.ctx, userId, PROFILE, "self", { kind: "setup" });
  const state: Record<string, unknown> = { device: lab.key, profile_accepted: { digest: profileDigest(PROFILE), body: PROFILE, userId }, [`notice:${userId}`]: sha256(lab.t.ctx.settings.get("notice.recorded_text")) };
  for (const dir of [one, two]) state[`project:${sha256(dir)}`] = null;
  mkdirSync(join(home, "data/irl/memory"), { recursive: true });
  writeFileSync(join(home, `data/irl/memory/account-${userId}.md`), serializeNotes({ ...emptyNotes(), coding: [NOTE] }));
  writeFileSync(join(home, "data/irl/state.json"), JSON.stringify(state), { mode: 0o600 });

  return {
    root: r.root,
    home,
    one,
    two,
    /** `irl-update` with the newer release, answered with `answer`: its exit code and all it said. */
    async update(answer: string) {
      const said: string[] = [];
      return { code: await update(deps(r.next, { answer, said, program: join(home, "bin/irl-update") }), { service }), said: said.join("\n") };
    },
  };
}
export type Laptop = Awaited<ReturnType<typeof startLaptop>>;

/** `irl` in a terminal of its own, on a tmux server of its own. */
export function openWindow(laptop: Laptop, { folder = laptop.one, cols = 100, rows = 32, args = "" } = {}) {
  // In the root, because the path of a socket has to be short.
  const socket = mkdtempSync(join(laptop.root, "t")) + "/s";
  const tmux = (...args: string[]) => {
    const r = Bun.spawnSync(["tmux", "-S", socket, "-f", "/dev/null", ...args], { env: { ...cleanEnv(laptop.root), PATH: process.env.PATH } });
    return { ok: r.exitCode === 0, text: r.stdout.toString(), error: r.stderr.toString() };
  };
  const variables = Object.entries(cleanEnv(laptop.root)).map(([name, value]) => `'${name}=${value}'`).join(" ");
  const started = tmux("new-session", "-d", "-s", "irl", "-x", `${cols}`, "-y", `${rows}`, "-c", folder, `exec env -i ${variables} '${laptop.home}/bin/irl' ${args}`);
  if (!started.ok) throw new Error(`tmux did not start: ${started.error}`);

  const w = {
    screen: () => tmux("capture-pane", "-p", "-t", "irl").text,
    /** The screen's words with single spaces, so that a sentence is found over a line break. */
    text: () => w.screen().replace(/\s+/g, " "),
    /** The plugin's status line. */
    line: () => w.screen().split("\n").findLast((l) => l.includes("IRL · "))?.trim() ?? "",
    keys: (...keys: string[]) => void tmux("send-keys", "-t", "irl", ...keys),
    type: (text: string) => void tmux("send-keys", "-t", "irl", "-l", text),
    /** Types a text that is not on screen yet, and presses Enter once it is there. */
    async send(text: string) {
      w.type(text);
      await w.shows(text);
      w.keys("Enter");
    },
    shows: (text: string) => until(`"${text}" on screen`, () => w.text().includes(text)),
    lineShows: (text: string) => until(`"${text}" in the status line`, () => w.line().includes(text)),
    resize: (cols: number, rows: number) => void tmux("resize-window", "-t", "irl", "-x", `${cols}`, "-y", `${rows}`),
    running: () => programsIn(laptop.home).length > 0,
    async close() {
      tmux("kill-server");
      await until("the end of OpenCode", () => programsIn(laptop.home).length === 0);
    },
  };
  return w;
}
export type Window = ReturnType<typeof openWindow>;
