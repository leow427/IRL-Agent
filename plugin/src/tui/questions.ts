/**
 * A question the server part asks: it opens its dialog and calls `done` once that dialog has closed for any reason. A
 * question that throws or rejects counts as answered.
 */
export type Question = (done: () => void) => void | Promise<void>;

/**
 * The server part's questions, one dialog at a time (PA-84, PA-82). OpenCode shows one dialog, and a new one closes
 * the one open, so a question opens only while `canOpen` says no dialog is on screen, and a second question waits
 * until the first one's dialog has closed. A question that could not open waits for `retry`. The next opens a moment
 * later, because the host runs a dialog's close callback while it still clears its own stack. After `dispose` nothing
 * opens.
 */
export function createQuestions(later: (fn: () => void) => void, canOpen: () => boolean) {
  const waiting: Question[] = [];
  let open = false;
  let disposed = false;
  function next(): void {
    open = false;
    if (disposed || waiting.length === 0 || !canOpen()) return;
    const q = waiting.shift()!;
    open = true;
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      later(next);
    };
    try {
      void Promise.resolve(q(done)).catch(done);
    } catch {
      done();
    }
  }
  return {
    ask(q: Question): void {
      waiting.push(q);
      if (!open) next();
    },
    /** Opens a waiting question if none is open and no dialog is on screen. */
    retry(): void {
      if (!open) next();
    },
    /** Whether a question's dialog is open. */
    isOpen: () => open,
    dispose(): void {
      disposed = true;
      waiting.length = 0;
    },
  };
}
