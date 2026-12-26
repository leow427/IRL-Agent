import { expect, test } from "bun:test";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { until } from "../../../service/test/support/wait";
import type { IrlApi } from "../../src/core/api";
import type { ClientStorage } from "../../src/core/file-storage";
import { createAccount, SIGNED_OUT_POLL_MS } from "../../src/core/sign-in";
import { createStore } from "../../src/core/store";

test("a sign-in whose key the window's own poll already adopted keeps the open stream's state", async () => {
  const clock = new FakeClock();
  const store = createStore();
  // The `greeted:` write is held back, as when another window holds the lock, so the signed-out poll runs meanwhile.
  const values = new Map<string, unknown>();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  let greetedPending = false;
  const storage: ClientStorage = {
    get: async (k) => values.get(k),
    set: async (k, v) => {
      if (k.startsWith("greeted:")) {
        greetedPending = true;
        await held;
      }
      values.set(k, v);
    },
    remove: async (k) => void values.delete(k),
    compareAndSet: async (k, expected, v) => values.get(k) === expected && !!values.set(k, v),
    compareAndRemove: async (k, v) => values.get(k) === v && values.delete(k),
  };
  const user = { id: 3, display_name: "Person C", role: "staff" as const };
  const api = {
    enroll: async () => ({ user, device_key: "irld_new", first_device: true, device: { limited_until: null } }),
  } as unknown as IrlApi;
  // A live status that reports `ok` once its stream opens, and that a second start leaves alone, as the real one does.
  let starts = 0;
  let running = false;
  const account = createAccount({
    api,
    storage,
    store,
    clock,
    hostname: "laptop",
    platform: "darwin",
    clientVersion: "0.3.0",
    greetingTyping: true,
    start: () => {
      starts++;
      if (running) return;
      running = true;
      store.update({ service: "ok" });
    },
    stop: () => void (running = false),
    dropDevice: async () => {},
  });
  store.update({ service: "signed_out" });
  account.watch();
  const signingIn = account.signIn({ student_id: "0000003" });
  await until(() => greetedPending);
  // Each change of the service state, from here on.
  const services: string[] = [];
  store.onChange((s) => void (services.at(-1) !== s.service && services.push(s.service)));
  clock.advance(SIGNED_OUT_POLL_MS);
  await until(() => starts === 1);
  // The adopted key leaves signed_out at once, which closes the sign-in dialog before the stream answers.
  expect(services).toEqual(["connecting", "ok"]);
  release();
  expect(await signingIn).toEqual({ display_name: "Person C", first_device: true });
  expect(starts).toBe(2);
  // The stream is open and the service sends a status only on a change, so the state must not fall back to connecting.
  expect(services).toEqual(["connecting", "ok"]);
  // The sign-in still names the first device, which the poll did not know.
  expect(store.get().greeting?.text).toBe("Hello, Person C");
});
