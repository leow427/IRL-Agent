/**
 * On Windows `status` is only the low byte of the exit status: 1060 arrives as 36, and 256 as 0.
 * A check that must not be fooled by a false 0 also reads the output.
 */
export type RunResult = { status: number; stdout: string; stderr: string };

/** Runs a program with an argument list, never through a shell. `env` adds to the process's own variables, and `signal` kills it, also when it ignores a request to stop. */
export type Run = (cmd: string, args: readonly string[], o?: { stdin?: Uint8Array; env?: Record<string, string>; signal?: AbortSignal }) => Promise<RunResult>;

export const spawnRun: Run = async (cmd, args, o = {}) => {
  // Bun.spawn on Windows looks for a bare name in the working directory before PATH, where anyone could have put one.
  const program = Bun.which(cmd, { PATH: o.env?.PATH ?? process.env.PATH ?? "" });
  // 127 is the status a shell gives for a program it cannot find.
  if (!program) return { status: 127, stdout: "", stderr: `${cmd} was not found.` };
  let child;
  try {
    child = Bun.spawn([program, ...args], { stdin: o.stdin ?? "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...o.env }, signal: o.signal, killSignal: "SIGKILL" });
  } catch (error) {
    return { status: 127, stdout: "", stderr: String(error) };
  }
  const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { status, stdout, stderr };
};

/** How long one short command may take. */
const COMMAND_TIMEOUT_MS = 30_000;
/** The status of a command that was ended by its time limit. No program has it. */
export const TIMED_OUT = -1;

/** The same `run` with a time limit for each command. One that is ended reports a failure. */
export const limited =
  (run: Run, ms = COMMAND_TIMEOUT_MS): Run =>
  (cmd, args, o) => {
    const limit = AbortSignal.timeout(ms);
    const late = new Promise<RunResult>((done) =>
      limit.addEventListener("abort", () => done({ status: TIMED_OUT, stdout: "", stderr: `It did not end within ${ms / 1000} seconds.` }), { once: true }),
    );
    // Not only the signal: `run` waits for the output, which a program that the ended one had started can hold open.
    return Promise.race([run(cmd, args, { ...o, signal: o?.signal ? AbortSignal.any([o.signal, limit]) : limit }), late]);
  };
