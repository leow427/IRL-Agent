import { expect, test } from "bun:test";
import { retryHeld, retryHeldSync } from "../src/held-files";

/** Fails `times` times with `code`, then answers "done". */
function held(times: number, code = "EBUSY") {
  const state = { calls: 0 };
  const work = () => {
    if (state.calls++ < times) throw Object.assign(new Error(code), { code });
    return "done";
  };
  return { state, work };
}

test("work on a file that Windows reports as held is tried again until it succeeds", async () => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) {
    const [a, b] = [held(2, code), held(2, code)];
    expect(await retryHeld(async () => a.work(), "win32")).toBe("done");
    expect(retryHeldSync(b.work, "win32")).toBe("done");
    expect([a.state.calls, b.state.calls]).toEqual([3, 3]);
  }
});

test("a file that stays held fails after 20 tries", async () => {
  const [a, b] = [held(99), held(99)];
  await expect(retryHeld(async () => a.work(), "win32")).rejects.toThrow("EBUSY");
  expect(() => retryHeldSync(b.work, "win32")).toThrow("EBUSY");
  expect([a.state.calls, b.state.calls]).toEqual([20, 20]);
}, 15_000);

test("any other failure, and any failure outside Windows, is thrown at once", async () => {
  for (const [code, platform] of [["ENOSPC", "win32"], ["EACCES", "linux"], ["EPERM", "darwin"]] as const) {
    const [a, b] = [held(1, code), held(1, code)];
    await expect(retryHeld(async () => a.work(), platform)).rejects.toThrow(code);
    expect(() => retryHeldSync(b.work, platform)).toThrow(code);
    expect([a.state.calls, b.state.calls]).toEqual([1, 1]);
  }
});
