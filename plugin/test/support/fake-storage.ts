import type { ClientStorage } from "../../src/core/file-storage";

/** An in-memory ClientStorage for unit tests, which copies values in and out as the file storage does. */
export function createFakeStorage(): ClientStorage {
  const values = new Map<string, unknown>();
  return {
    get: async (key) => structuredClone(values.get(key)),
    set: async (key, value) => void values.set(key, structuredClone(value)),
    remove: async (key) => void values.delete(key),
    compareAndSet: async (key, expected, value) => Bun.deepEquals(values.get(key), expected, true) && !!values.set(key, structuredClone(value)),
    compareAndRemove: async (key, expected) => values.has(key) && Bun.deepEquals(values.get(key), expected, true) && values.delete(key),
  };
}
