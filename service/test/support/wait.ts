/** Lets pending promise callbacks run by yielding to the event loop a few times; reads no clock. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Polls until cond holds, for tests that wait on real loopback I/O such as a reply from the fake engine. */
export async function until(cond: () => boolean) {
  while (!cond()) await Bun.sleep(1);
}
