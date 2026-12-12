import { expect, test } from "bun:test";
import { createFakeStorage } from "./fake-storage";

test("the fake storage copies values and removes a key only when it holds the expected value", async () => {
  const s = createFakeStorage();
  const account = { name: "Person A" };
  await s.set("account", account);
  account.name = "Person B";
  const read = (await s.get("account")) as { name: string };
  read.name = "Person C";
  expect(await s.get("account")).toEqual({ name: "Person A" });
  expect(await s.compareAndRemove("account", { name: "Person B" })).toBe(false);
  expect(await s.compareAndRemove("account", { name: "Person A" })).toBe(true);
  expect(await s.get("account")).toBeUndefined();
  expect(await s.compareAndRemove("account", { name: "Person A" })).toBe(false);
});
