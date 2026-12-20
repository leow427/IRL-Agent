import type { Clock } from "./clock";

export type LogValue = string | number | boolean | null;
type Fields = Record<string, LogValue>;

export interface Logger {
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  error(event: string, fields?: Fields): void;
}

export function createLogger(sink: (line: string) => void, clock: Pick<Clock, "now">): Logger {
  const write = (level: string) => (event: string, fields?: Fields) => {
    const head = { ts: new Date(clock.now()).toISOString(), level, event };
    // head goes first for key order and last so fields cannot overwrite it
    sink(JSON.stringify(Object.assign({ ...head }, fields, head)));
  };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}
