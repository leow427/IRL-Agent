/**
 * A question the server part asks: it opens its dialog and calls `done` once that dialog has closed for any reason. A
 * question that throws or rejects counts as answered.
 */
export type Question = (done: () => void) => void | Promise<void>;

/**
 * The server part's questions, one dialog at a time (PA-84, PA-82). OpenCode shows one dialog, and a new one closes
 * the one open, so a question opens only while `canOpen` says no dialog is on screen, and a second question waits
 * until the first one's dialog has closed. A question can also name its own condition, and one that does not hold lets
 * the questions behind it go first. A question that could not open waits for `retry`. The next opens a moment
 * later, because the host runs a dialog's close callback while it still clears its own stack. After `dispose` nothing
 * opens.
 */
export function createQuestions(later: (fn: () => void) => void, canOpen: () => boolean) {
  const waiting: Array<{ q: Question; ready: () => boolean }> = [];
  let open = false;
  let disposed = false;
  function next(): void {
    open = false;
    if (disposed || waiting.length === 0 || !canOpen()) return;
    const i = waiting.findIndex((w) => w.ready());
    if (i === -1) return;
    const { q } = waiting.splice(i, 1)[0]!;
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
    ask(q: Question, ready = () => true): void {
      waiting.push({ q, ready });
      if (!open) next();
    },
    /** Opens a waiting question that is ready if none is open and no dialog is on screen. */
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
