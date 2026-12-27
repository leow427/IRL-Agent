import { spyOn } from "bun:test";
import * as fsp from "node:fs/promises";

const OPERATIONS = ["appendFile", "chmod", "link", "mkdir", "readdir", "readFile", "rename", "stat", "unlink", "writeFile"] as const;

/**
 * Counts the file work under way in this process: the operations of `node:fs/promises`, and the real 100 ms between two
 * tries on a file that Windows reports as held. File work takes real time, so a test that moves a fake clock waits for
 * `idle` first. Otherwise a disk that stalls for a moment uses up a time limit on that clock, such as the 5 seconds of
 * the state file's lock. One at a time: a second one before `restore` would count its own operations without end.
 */
export function trackFileWork() {
  const sleep = Bun.sleep;
  let underWay = 0;
  const work = {
    /** Runs at the start of each operation, as part of it, so a test can hold a file. */
    before: async (_operation: string): Promise<void> => {},
    /** Makes the first rename, which a writer does while it holds the lock, stall as a busy disk does. */
    stallOnce(): void {
      let stalled = false;
      work.before = async (operation) => {
        if (operation !== "rename" || stalled) return;
        stalled = true;
        await sleep(300);
      };
    },
    async idle(): Promise<void> {
      while (underWay > 0) await sleep(1);
    },
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
  const counted = async <T>(run: () => Promise<T>): Promise<T> => {
    underWay++;
    try {
      return await run();
    } finally {
      underWay--;
    }
  };
  const spies = [
    ...OPERATIONS.map((name) => {
      const real = fsp[name] as (...args: unknown[]) => Promise<unknown>;
      return spyOn(fsp, name).mockImplementation(((...args: unknown[]) => counted(async () => (await work.before(name), real(...args)))) as never);
    }),
    spyOn(Bun, "sleep").mockImplementation((ms) => counted(() => sleep(ms))),
  ];
  return work;
}
