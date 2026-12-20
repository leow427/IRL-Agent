import { createHash } from "node:crypto";
import type { IrlApi } from "./api";
import type { ClientStorage } from "./file-storage";
import type { Store } from "./store";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** PA-238: which notice text each account last closed with OK on this laptop, kept as a digest under `notice:{userId}`. */
export function createNotice({ api, storage, store }: { api: IrlApi; storage: ClientStorage; store: Store }) {
  const keyOf = (userId: number) => `notice:${userId}`;
  const setDue = (noticeDue: boolean) => void (store.get().noticeDue !== noticeDue && store.update({ noticeDue }));

  /** Whether `text` differs from the one the account confirmed, which the state then says too. */
  async function check(userId: number, text: string): Promise<boolean> {
    const due = (await storage.get(keyOf(userId))) !== digest(text);
    // The account may have changed meanwhile, and the state is the new one's.
    if (store.get().account?.userId === userId) setDue(due);
    return due;
  }

  return {
    check,
    /** At each opening of the live status. A failed read changes nothing. */
    async refresh(userId: number): Promise<void> {
      try {
        await check(userId, (await api.notice()).notice);
      } catch {
        // The next opening reads it again.
      }
    },
    /** OK on the dialog that showed `text`. */
    async seen(userId: number, text: string): Promise<void> {
      await storage.set(keyOf(userId), digest(text));
      if (store.get().account?.userId === userId) setDue(false);
    },
  };
}
