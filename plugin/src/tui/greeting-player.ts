import type { Clock, TimerId } from "../core/clock";
import { typingFrames } from "../view/greeting";
import type { SignalFactory } from "./signal";

/**
 * Types the greeting out once (D-52): over one second with a cursor block, finished at once by `finish`, and never
 * typed again for the same line in a run, so it stays as plain words.
 */
export function createGreetingPlayer(clock: Clock, createSignal: SignalFactory) {
  const [shown, setShown] = createSignal("");
  const [typing, setTyping] = createSignal(false);
  let played: string | null = null;
  let timer: TimerId | null = null;

  const stop = () => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
  };
  const finish = () => {
    stop();
    if (played !== null) setShown(played);
    setTyping(false);
  };

  return {
    /** The line as drawn now. */
    line: () => shown() + (typing() ? "▌" : ""),
    /** Whether the line is still being typed. */
    typing,
    play(text: string, animate: boolean) {
      if (text === played) return;
      stop();
      played = text;
      if (!animate) return finish();
      const frames = typingFrames(text);
      setShown("");
      setTyping(true);
      const next = (i: number, at: number) => {
        const frame = frames[i];
        if (!frame) return finish();
        timer = clock.setTimeout(() => {
          setShown(frame.text);
          next(i + 1, frame.atMs);
        }, frame.atMs - at);
      };
      next(0, 0);
    },
    finish,
    dispose: stop,
  };
}
