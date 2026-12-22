/**
 * Windows refuses to rename, delete or open a file that another program holds, such as a virus scanner that reads a new
 * file or another window that reads the old one. It lets go after a moment, so the work is tried again: 20 times in all,
 * 100 ms apart. Elsewhere, and for any other failure, the first error is thrown.
 */
const TRIES = 20;
const WAIT_MS = 100;

const isHeld = (e: unknown, platform: NodeJS.Platform) => platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "");

export async function retryHeld<T>(work: () => Promise<T>, platform = process.platform): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      if (attempt === TRIES || !isHeld(e, platform)) throw e;
      await Bun.sleep(WAIT_MS);
    }
  }
}

/** `retryHeld` for a program that may block, such as the installer. */
export function retryHeldSync<T>(work: () => T, platform = process.platform): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return work();
    } catch (e) {
      if (attempt === TRIES || !isHeld(e, platform)) throw e;
      Bun.sleepSync(WAIT_MS);
    }
  }
}
